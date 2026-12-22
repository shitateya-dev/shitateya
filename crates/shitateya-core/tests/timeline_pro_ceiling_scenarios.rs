use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageBuffer, Rgba};
use shitateya_core::features::timeline::adapters::{
    BeatDetectionAdapter, FfmpegVideoExporter, InMemoryTimelineRepository,
    RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, AudioSplitEdit, BeatDetectionOptions, ClipColorAdjustment,
    ClipPlacementMode, ClipTransform, SpeedKeyframe, SpeedRampSegment, SpeedRampSpec,
    StyledTransitionSpec, TimelineClip, TimelineError, TimelineMarker, TimelineMarkerKind,
    TimelineSequence, TransitionStyle, VideoExportSpec,
};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempProCeilingDir {
    root: PathBuf,
}

impl TempProCeilingDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_pro_ceiling_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp scenario directory must be created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempProCeilingDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn ffmpeg_available() -> bool {
    FfmpegVideoExporter::is_ffmpeg_available()
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_pixel(width, height, Rgba(rgba));
    img.save(path).expect("solid PNG must be written");
}

fn write_checkered_png(path: &Path, width: u32, height: u32, color_a: [u8; 4], color_b: [u8; 4]) {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_fn(width, height, |x, y| {
        if ((x / 16) + (y / 16)) % 2 == 0 {
            Rgba(color_a)
        } else {
            Rgba(color_b)
        }
    });
    img.save(path).expect("checkered PNG must be written");
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn extract_frame_rgb_mean(video_path: &Path, time_sec: f64) -> (f64, f64, f64) {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            video_path.to_str().expect("utf8 path"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("ffmpeg frame extraction must execute");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg frame extraction failed at {time_sec:.3}s: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let img = image::load_from_memory(&output.stdout)
        .expect("extracted frame must decode as PNG")
        .to_rgb8();
    let mut sum_r = 0u64;
    let mut sum_g = 0u64;
    let mut sum_b = 0u64;
    let count = (u64::from(img.width()) * u64::from(img.height())).max(1);
    for px in img.pixels() {
        sum_r += u64::from(px[0]);
        sum_g += u64::from(px[1]);
        sum_b += u64::from(px[2]);
    }
    (
        sum_r as f64 / count as f64,
        sum_g as f64 / count as f64,
        sum_b as f64 / count as f64,
    )
}

fn measure_mean_volume_db(media_path: &Path, start_sec: f64, end_sec: f64) -> f64 {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-nostats",
            "-i",
            media_path.to_str().expect("utf8 path"),
            "-vn",
            "-af",
            &format!(
                "atrim=start={start_sec:.3}:end={end_sec:.3},asetpts=PTS-STARTPTS,volumedetect"
            ),
            "-f",
            "null",
            "-",
        ])
        .output()
        .expect("ffmpeg volumedetect must run");
    assert!(
        output.status.success(),
        "ffmpeg volumedetect failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    for line in stderr.lines() {
        if let Some(idx) = line.find("mean_volume:") {
            let token = line[idx + "mean_volume:".len()..]
                .split_whitespace()
                .next()
                .unwrap_or("");
            if let Ok(db) = token.parse::<f64>() {
                return db;
            }
        }
    }
    panic!("volumedetect did not report mean_volume:\n{stderr}");
}

fn generate_video_with_sine_audio(path: &Path, color: &str, freq_hz: u32, duration_sec: f64) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c={color}:s=160x90:r=24:d={duration_sec:.3}"),
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency={freq_hz}:sample_rate=48000:duration={duration_sec:.3}"),
            "-af",
            "volume=0.5,aformat=channel_layouts=stereo",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            path.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("ffmpeg video+audio fixture generation must run");
    assert!(status.success(), "ffmpeg fixture generation failed");
}

fn generate_two_zone_speed_ramp_video(path: &Path) {
    // 0.0..0.5s pure red + 440Hz, 0.5..1.5s pure blue + 440Hz, 1.5..2.0s pure green + 440Hz
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=#e02020:s=160x90:r=24:d=0.500",
            "-f",
            "lavfi",
            "-i",
            "color=c=#2040e0:s=160x90:r=24:d=1.000",
            "-f",
            "lavfi",
            "-i",
            "color=c=#20c040:s=160x90:r=24:d=0.500",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=2.000",
            "-filter_complex",
            "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v];[3:a]volume=0.4,aformat=channel_layouts=stereo[a]",
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            path.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("ffmpeg two-zone video fixture must run");
    assert!(status.success(), "two-zone video generation failed");
}

/// Writes a deterministic 16-bit mono PCM WAV click track at `bpm` over `duration_sec`.
fn write_click_track_wav(path: &Path, bpm: f64, duration_sec: f64, sample_rate: u32) {
    let total_samples = (duration_sec * f64::from(sample_rate)).round() as usize;
    let beat_interval_samples = ((60.0 / bpm) * f64::from(sample_rate)).round() as usize;
    let click_len = ((0.030) * f64::from(sample_rate)).round() as usize; // 30ms percussive burst

    let mut pcm: Vec<i16> = vec![0; total_samples];
    let mut beat_pos = 0usize;
    while beat_pos < total_samples {
        for offset in 0..click_len {
            let idx = beat_pos + offset;
            if idx >= total_samples {
                break;
            }
            let t = offset as f64 / f64::from(sample_rate);
            let env = (-t * 90.0).exp();
            let wave = (2.0 * std::f64::consts::PI * 1_000.0 * t).sin();
            let sample = (wave * env * 0.90 * f64::from(i16::MAX)) as i16;
            pcm[idx] = pcm[idx].saturating_add(sample);
        }
        beat_pos += beat_interval_samples;
    }

    let data_bytes = (pcm.len() * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = sample_rate * 2;
    let mut wav = Vec::with_capacity((44 + data_bytes) as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // Mono
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); // Block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // Bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for s in pcm {
        wav.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, wav).expect("click track WAV must be written");
}

#[test]
fn scenario_adjustment_clip_spans_cut_boundary_with_flash_blur_and_real_ffmpeg_export() {
    let dir = TempProCeilingDir::new("adjustment_clip");
    let clip_a_path = dir.path("clip_a.png");
    let clip_b_path = dir.path("clip_b.png");
    let out_mp4 = dir.path("adjustment_out.mp4");
    write_solid_png(&clip_a_path, 160, 90, [20, 32, 48, 255]);
    write_solid_png(&clip_b_path, 160, 90, [20, 48, 32, 255]);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    flows
        .initialize_timeline("proj_adj".to_string(), 160, 90, 24)
        .expect("timeline init");
    flows
        .add_clip(
            "proj_adj",
            "v1",
            make_clip("c_a", "Scene A", &clip_a_path, 0, 1_000, 0),
            ClipPlacementMode::Append,
        )
        .expect("add clip A");
    flows
        .add_clip(
            "proj_adj",
            "v1",
            make_clip("c_b", "Scene B", &clip_b_path, 1_000, 1_000, 0),
            ClipPlacementMode::Append,
        )
        .expect("add clip B");

    // Place a single global adjustment clip crossing the 1000ms cut boundary [700ms..1300ms)
    let mut adj = AdjustmentClip::new("adj_cut_flash", "Cut Flash + Blur", 700, 600);
    adj.flash_intensity = 0.85;
    adj.gaussian_blur_sigma = 6.0;
    adj.zoom = 1.15;
    adj.light_leak_intensity = 0.30;
    adj.rgb_glitch_px = 6.0;
    adj.vignette_intensity = 0.35;
    let seq = flows
        .upsert_adjustment_clip("proj_adj", adj)
        .expect("upsert adjustment clip");

    assert!(seq.active_adjustment_clips_at(300).is_empty());
    assert_eq!(seq.active_adjustment_clips_at(850).len(), 1);
    assert_eq!(seq.active_adjustment_clips_at(1_150).len(), 1);
    assert!(seq.active_adjustment_clips_at(1_700).is_empty());

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = flows
        .plan_video_export("proj_adj", &export_spec)
        .expect("plan export");
    assert_eq!(plan.adjustment_clips.len(), 1);
    assert!(plan
        .filter_complex
        .contains("enable='between(t,0.700,1.300)'"));
    assert!(plan.filter_complex.contains("gblur=sigma=6.00"));
    assert!(plan.filter_complex.contains("rgbashift="));
    assert!(plan.filter_complex.contains("vignette="));

    if !ffmpeg_available() {
        return;
    }

    let outcome = flows
        .export_video("proj_adj", &export_spec)
        .expect("real ffmpeg export with adjustment clip must succeed");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());

    let (r_before, g_before, b_before) = extract_frame_rgb_mean(&out_mp4, 0.30);
    let (r_cut_a, g_cut_a, b_cut_a) = extract_frame_rgb_mean(&out_mp4, 0.85);
    let (r_cut_b, g_cut_b, b_cut_b) = extract_frame_rgb_mean(&out_mp4, 1.15);
    let (r_after, g_after, b_after) = extract_frame_rgb_mean(&out_mp4, 1.70);

    let lum_before = (r_before + g_before + b_before) / 3.0;
    let lum_cut_a = (r_cut_a + g_cut_a + b_cut_a) / 3.0;
    let lum_cut_b = (r_cut_b + g_cut_b + b_cut_b) / 3.0;
    let lum_after = (r_after + g_after + b_after) / 3.0;

    assert!(
        lum_cut_a > lum_before + 60.0,
        "Adjustment flash should brighten Scene A side of cut: before={lum_before:.1}, cut_a={lum_cut_a:.1}"
    );
    assert!(
        lum_cut_b > lum_after + 60.0,
        "Adjustment flash should brighten Scene B side of cut: after={lum_after:.1}, cut_b={lum_cut_b:.1}"
    );
}

#[test]
fn scenario_j_cut_and_l_cut_audio_split_edits_render_at_exact_timestamps() {
    let dir = TempProCeilingDir::new("jl_cut");
    let silent_a = dir.path("scene_a.png");
    let silent_c = dir.path("scene_c.png");
    let dialogue_b = dir.path("scene_b_dialogue.mp4");
    let out_mp4 = dir.path("jl_cut_out.mp4");
    write_solid_png(&silent_a, 160, 90, [30, 30, 60, 255]);
    write_solid_png(&silent_c, 160, 90, [60, 30, 30, 255]);

    if ffmpeg_available() {
        generate_video_with_sine_audio(&dialogue_b, "#307030", 440, 5.0);
    }

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    flows
        .initialize_timeline("proj_jl".to_string(), 160, 90, 24)
        .expect("init");
    flows
        .add_clip(
            "proj_jl",
            "v1",
            make_clip("clip_a", "Intro", &silent_a, 0, 2_000, 0),
            ClipPlacementMode::Append,
        )
        .expect("add clip_a");
    flows
        .add_clip(
            "proj_jl",
            "v1",
            make_clip("clip_b", "Dialogue", &dialogue_b, 2_000, 2_000, 1_000),
            ClipPlacementMode::Append,
        )
        .expect("add clip_b");
    flows
        .add_clip(
            "proj_jl",
            "v1",
            make_clip("clip_c", "Outro", &silent_c, 4_000, 2_000, 0),
            ClipPlacementMode::Append,
        )
        .expect("add clip_c");

    // J-cut (600ms lead-in before 2000ms -> starts at 1400ms) + L-cut (800ms trail-out past 4000ms -> ends at 4800ms)
    let split_edit = AudioSplitEdit::new("clip_b", 600, 800, false);
    let seq = flows
        .set_audio_split_edit("proj_jl", split_edit.clone())
        .expect("set J/L cut");

    let (_, clip_b) = seq.find_clip("clip_b").expect("clip_b exists");
    let window = split_edit.resolve_audio_window(clip_b);
    assert_eq!(window.start_ms, 1_400);
    assert_eq!(window.duration_ms, 3_400);
    assert_eq!(window.source_in_ms, 400);
    assert_eq!(window.end_ms, 4_800);

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = flows
        .plan_video_export("proj_jl", &export_spec)
        .expect("plan export");
    let split_track = plan
        .audio_tracks
        .iter()
        .find(|t| t.track_id == "a_split_edits")
        .expect("a_split_edits audio track must be generated");
    assert_eq!(split_track.clips.len(), 1);
    assert_eq!(split_track.clips[0].start_ms, 1_400);
    assert_eq!(split_track.clips[0].duration_ms, 3_400);
    assert_eq!(split_track.clips[0].source_in_ms, 400);
    assert!(plan.filter_complex.contains("adelay=1400|1400"));

    // Verify MusicOnly preset excludes split dialogue audio
    let music_only_plan = flows
        .plan_video_export(
            "proj_jl",
            &VideoExportSpec {
                mix_preset: AudioMixPreset::MusicOnly,
                ..export_spec.clone()
            },
        )
        .expect("music-only plan");
    assert!(music_only_plan
        .audio_tracks
        .iter()
        .all(|t| t.track_id != "a_split_edits"));

    if !ffmpeg_available() {
        return;
    }

    let outcome = flows
        .export_video("proj_jl", &export_spec)
        .expect("real J/L cut export must succeed");
    assert!(outcome.executed_ffmpeg);

    let db_before = measure_mean_volume_db(&out_mp4, 0.15, 1.15);
    let db_j_cut = measure_mean_volume_db(&out_mp4, 1.55, 1.90);
    let db_main = measure_mean_volume_db(&out_mp4, 2.20, 3.80);
    let db_l_cut = measure_mean_volume_db(&out_mp4, 4.15, 4.65);
    let db_after = measure_mean_volume_db(&out_mp4, 5.10, 5.80);

    assert!(
        db_before < -60.0,
        "Expected silence before J-cut lead-in, got {db_before:.1} dB"
    );
    assert!(
        db_j_cut > -35.0 && (db_j_cut - db_main).abs() < 1.5,
        "Expected full-level J-cut audio before video cut at 2.0s: j_cut={db_j_cut:.1} dB, main={db_main:.1} dB"
    );
    assert!(
        db_main > -35.0,
        "Expected audible main dialogue, got {db_main:.1} dB"
    );
    assert!(
        db_l_cut > -35.0 && (db_l_cut - db_main).abs() < 1.5,
        "Expected full-level L-cut audio trailing past 4.0s cut: l_cut={db_l_cut:.1} dB, main={db_main:.1} dB"
    );
    assert!(
        db_after < -60.0,
        "Expected silence after L-cut ends at 4.8s, got {db_after:.1} dB"
    );

    // Detached audio placement check
    let mut detached_edit = AudioSplitEdit::new("clip_b", 0, 0, true);
    detached_edit.detached_start_ms = Some(500);
    detached_edit.detached_duration_ms = Some(1_200);
    let detached_win = detached_edit.resolve_audio_window(clip_b);
    assert_eq!(detached_win.start_ms, 500);
    assert_eq!(detached_win.duration_ms, 1_200);
    assert_eq!(detached_win.end_ms, 1_700);
}

#[test]
fn scenario_speed_ramp_fast_to_slow_exports_real_mp4_with_setpts_and_atempo_concat() {
    let dir = TempProCeilingDir::new("speed_ramp");
    let src_video = dir.path("ramp_source.mp4");
    let out_mp4 = dir.path("ramp_out.mp4");

    if ffmpeg_available() {
        generate_two_zone_speed_ramp_video(&src_video);
    }

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    flows
        .initialize_timeline("proj_ramp".to_string(), 160, 90, 24)
        .expect("init");
    flows
        .add_clip(
            "proj_ramp",
            "v1",
            make_clip("clip_ramp", "Action Shot", &src_video, 0, 2_250, 0),
            ClipPlacementMode::Append,
        )
        .expect("add video clip");
    flows
        .add_clip(
            "proj_ramp",
            "a_sfx",
            make_clip("audio_ramp", "Action Audio", &src_video, 0, 2_250, 0),
            ClipPlacementMode::Append,
        )
        .expect("add audio clip");

    // Output timeline 0..250ms at 2.0x (consumes 0..500ms red source)
    // + output 250..2250ms at 0.5x (consumes 500..1500ms blue source) = 2250ms output / 1500ms source
    let video_ramp = SpeedRampSpec::new(
        "clip_ramp",
        vec![
            SpeedRampSegment::new(0, 250, 2.0),
            SpeedRampSegment::new(250, 2_250, 0.5),
        ],
    );
    assert_eq!(video_ramp.total_source_duration_ms(), 1_500);
    assert_eq!(video_ramp.total_output_duration_ms(), 2_250);
    assert_eq!(video_ramp.map_output_to_source_ms(125), 250);
    assert_eq!(video_ramp.map_output_to_source_ms(1_250), 1_000);

    // Keyframe-to-segment builder sanity check
    let kf_ramp = SpeedRampSpec::from_keyframes(
        "clip_ramp",
        &[
            SpeedKeyframe {
                time_ms: 0,
                speed: 2.0,
            },
            SpeedKeyframe {
                time_ms: 1_000,
                speed: 0.5,
            },
        ],
        4,
    )
    .expect("keyframe speed ramp");
    assert_eq!(kf_ramp.segments.len(), 4);

    flows
        .set_clip_speed_ramp("proj_ramp", video_ramp)
        .expect("attach video speed ramp");
    flows
        .set_clip_speed_ramp(
            "proj_ramp",
            SpeedRampSpec::new(
                "audio_ramp",
                vec![
                    SpeedRampSegment::new(0, 250, 2.0),
                    SpeedRampSegment::new(250, 2_250, 0.5),
                ],
            ),
        )
        .expect("attach audio speed ramp");

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = flows
        .plan_video_export("proj_ramp", &export_spec)
        .expect("plan speed ramp");
    assert!(plan.filter_complex.contains("settb=1/1000000"));
    assert!(plan.filter_complex.contains(
        "if(lt(T,0.500000),0.000000+(T-0.000000)/2.000000,0.250000+(T-0.500000)/0.500000)"
    ));
    assert!(plan.filter_complex.contains("tpad=stop_mode=clone"));
    assert!(plan.filter_complex.contains("asplit=2"));
    assert!(plan.filter_complex.contains("atempo=2.000000"));
    assert!(plan.filter_complex.contains("atempo=0.500000"));
    assert!(plan.filter_complex.contains("concat=n=2:v=0:a=1"));

    if !ffmpeg_available() {
        return;
    }

    let outcome = flows
        .export_video("proj_ramp", &export_spec)
        .expect("real speed ramp MP4 export must succeed");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());

    // At output t=0.10s (inside 2.0x accelerated 0..0.25s red zone), red must dominate
    let (r_fast, _, b_fast) = extract_frame_rgb_mean(&out_mp4, 0.10);
    assert!(
        r_fast > b_fast + 80.0,
        "Fast 2.0x segment at t=0.10s should show red source zone: r={r_fast:.1}, b={b_fast:.1}"
    );

    // At output t=1.20s (inside 0.5x slowed 0.25..2.25s blue zone), blue must dominate
    let (r_slow, _, b_slow) = extract_frame_rgb_mean(&out_mp4, 1.20);
    assert!(
        b_slow > r_slow + 80.0,
        "Slow 0.5x segment at t=1.20s should show blue source zone: r={r_slow:.1}, b={b_slow:.1}"
    );
}

#[test]
fn scenario_all_eleven_transitions_expand_and_export_cleanly_in_real_ffmpeg() {
    let dir = TempProCeilingDir::new("transitions_11");
    let img_a = dir.path("scene_a.png");
    let img_b = dir.path("scene_b.png");
    write_checkered_png(&img_a, 160, 90, [220, 60, 40, 255], [140, 30, 20, 255]);
    write_checkered_png(&img_b, 160, 90, [40, 140, 230, 255], [20, 70, 150, 255]);

    assert_eq!(TransitionStyle::ALL.len(), 11);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    for style in TransitionStyle::ALL {
        let project_id = format!("proj_tr_{}", style.key());
        flows
            .initialize_timeline(project_id.clone(), 160, 90, 24)
            .expect("init");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip("clip_1", "Clip 1", &img_a, 0, 900, 0),
                ClipPlacementMode::Append,
            )
            .expect("add clip 1");
        flows
            .add_clip(
                &project_id,
                "v2",
                make_clip("clip_2", "Clip 2", &img_b, 500, 900, 0),
                ClipPlacementMode::Exact,
            )
            .expect("add clip 2");

        let mut spec = StyledTransitionSpec::new("clip_2", style, 400);
        spec.intensity = 0.85;
        if style == TransitionStyle::AngledWipe {
            spec.angle_deg = Some(45.0);
        }
        flows
            .set_styled_transition(&project_id, spec)
            .expect("attach styled transition");

        let out_mp4 = dir.path(&format!("tr_{}.mp4", style.key()));
        let export_spec = VideoExportSpec {
            output_path: out_mp4.to_string_lossy().to_string(),
            width: 160,
            height: 90,
            fps: 24,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let plan = flows
            .plan_video_export(&project_id, &export_spec)
            .expect("plan transition");

        // Verify style-specific FFmpeg filter expansion
        let expected_token = match style {
            TransitionStyle::CrossDissolve => "fade=t=in:st=0:d=0.400:alpha=1",
            TransitionStyle::DipBlack => "fade=t=in:st=0:d=0.400:color=#000000",
            TransitionStyle::WhiteFlash => "fade=t=in:st=0.180:d=0.220:color=#ffffff",
            TransitionStyle::WhipZoomIn => "zoompan=",
            TransitionStyle::WhipZoomOut => "zoompan=",
            TransitionStyle::Spin => "rotate=",
            TransitionStyle::BlurDissolve => "gblur=",
            TransitionStyle::LightLeak => "colorbalance=",
            TransitionStyle::GlitchRgb => "rgbashift=",
            TransitionStyle::FilmBurn => "noise=",
            TransitionStyle::AngledWipe => "alphaextract,geq=",
        };
        assert!(
            plan.filter_complex.contains(expected_token),
            "TransitionStyle::{style:?} filter_complex missing '{expected_token}':\n{}",
            plan.filter_complex
        );

        if ffmpeg_available() {
            let outcome = flows
                .export_video(&project_id, &export_spec)
                .unwrap_or_else(|err| {
                    panic!(
                        "Real FFmpeg export failed for TransitionStyle::{style:?}: {err}\nfilter_complex:\n{}",
                        plan.filter_complex
                    )
                });
            assert!(outcome.executed_ffmpeg);
            let meta = fs::metadata(&out_mp4).expect("exported mp4 must exist");
            assert!(
                meta.len() > 500,
                "Exported MP4 for {style:?} should be non-trivial"
            );
        }
    }
}

#[test]
fn scenario_bgm_120_bpm_click_track_auto_detects_beats_and_places_snappable_markers() {
    if !ffmpeg_available() {
        return;
    }

    let dir = TempProCeilingDir::new("beat_detect");
    let click_wav = dir.path("click_120bpm.wav");
    write_click_track_wav(&click_wav, 120.0, 4.0, 44_100);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    flows
        .initialize_timeline("proj_beats".to_string(), 1920, 1080, 30)
        .expect("init");

    // Pre-existing manual & section markers must survive beat re-detection
    flows
        .add_marker(
            "proj_beats",
            TimelineMarker::new(
                "sec_intro",
                250,
                "Intro Hook",
                "#f59e0b",
                TimelineMarkerKind::Section,
            ),
        )
        .expect("add section marker");
    flows
        .add_marker(
            "proj_beats",
            TimelineMarker::new(
                "man_note",
                2_250,
                "Logo Reveal",
                "#22c55e",
                TimelineMarkerKind::Manual,
            ),
        )
        .expect("add manual marker");

    let detector = BeatDetectionAdapter;
    let options = BeatDetectionOptions::default();
    let (seq, detected) = flows
        .detect_audio_beats_to_markers(
            "proj_beats",
            click_wav.to_str().expect("utf8 wav path"),
            &options,
            &detector,
        )
        .expect("real beat detection from 120 BPM WAV must succeed");

    assert!(
        (115.0..=125.0).contains(&detected.estimated_bpm),
        "Expected estimated BPM near 120.0, got {} (beats: {:?})",
        detected.estimated_bpm,
        detected.beat_times_ms
    );
    assert!(
        (7..=9).contains(&detected.beat_times_ms.len()),
        "Expected ~8 beats over 4.0s at 120 BPM, got {:?}",
        detected.beat_times_ms
    );

    // Every detected beat must sit close to a 500ms beat grid point
    for &beat_ms in &detected.beat_times_ms {
        let grid_nearest = ((f64::from(beat_ms) / 500.0).round() * 500.0) as u32;
        let err_ms = beat_ms.abs_diff(grid_nearest);
        assert!(
            err_ms <= 40,
            "Detected beat {beat_ms}ms drifted {err_ms}ms from 500ms grid {grid_nearest}ms"
        );
    }

    let beat_markers: Vec<&TimelineMarker> = seq
        .markers
        .iter()
        .filter(|m| m.kind == TimelineMarkerKind::Beat)
        .collect();
    assert_eq!(beat_markers.len(), detected.beat_times_ms.len());
    assert!(seq.markers.iter().any(|m| m.id == "sec_intro"));
    assert!(seq.markers.iter().any(|m| m.id == "man_note"));

    // Verify marker snapping within tolerance and miss outside tolerance
    let snapped = flows
        .snap_to_nearest_marker("proj_beats", 1_018, 50)
        .expect("snap query");
    assert!(
        snapped.is_some_and(|t| t.abs_diff(1_000) <= 40),
        "Expected snap near 1000ms beat, got {snapped:?}"
    );
    let no_snap = flows
        .snap_to_nearest_marker("proj_beats", 750, 20)
        .expect("miss query");
    assert_eq!(no_snap, None);

    // Remove manual marker and verify duplicate marker id rejection
    let after_rm = flows
        .remove_marker("proj_beats", "man_note")
        .expect("remove manual marker");
    assert!(!after_rm.markers.iter().any(|m| m.id == "man_note"));
    let dup = flows.add_marker(
        "proj_beats",
        TimelineMarker::new(
            "sec_intro",
            300,
            "Dup",
            "#ffffff",
            TimelineMarkerKind::Section,
        ),
    );
    assert!(matches!(dup, Err(TimelineError::InvalidSpec(_))));
}

#[test]
fn scenario_legacy_timeline_json_deserializes_cleanly_with_pro_ceiling_defaults() {
    let legacy_json = r#"{
        "project_id": "legacy_proj",
        "width": 1280,
        "height": 720,
        "fps": 30,
        "active_mix_preset": "full_mix",
        "tracks": [],
        "ducking_rules": [],
        "revision": 3
    }"#;
    let parsed: TimelineSequence =
        serde_json::from_str(legacy_json).expect("legacy TimelineSequence JSON must deserialize");
    assert!(parsed.adjustment_clips.is_empty());
    assert!(parsed.audio_split_edits.is_empty());
    assert!(parsed.speed_ramps.is_empty());
    assert!(parsed.styled_transitions.is_empty());
    assert!(parsed.markers.is_empty());

    // Round-trip serialization with populated pro-ceiling fields
    let mut seq = TimelineSequence::default_studio_layout("roundtrip".to_string(), 1920, 1080, 30);
    seq.upsert_adjustment_clip(AdjustmentClip::new("adj_1", "Grade", 0, 1_000))
        .expect("upsert adj");
    seq.add_marker(TimelineMarker::new(
        "m_1",
        500,
        "Beat 1",
        "#38bdf8",
        TimelineMarkerKind::Beat,
    ))
    .expect("add marker");
    let encoded = serde_json::to_string(&seq).expect("serialize");
    let decoded: TimelineSequence = serde_json::from_str(&encoded).expect("deserialize");
    assert_eq!(decoded, seq);
}
