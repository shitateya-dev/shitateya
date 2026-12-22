//! 利用者シナリオ: Fairlight 音声クリア化（話し声強調・歯擦音低減・50/60Hz電源ハム除去・
//! 風切り音カット・明瞭度）の `.sht` 永続化および実書き出し MP4 / WAV 音声パリティ検証（Issue #436）。

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    encode_stereo_f32_pcm_to_wav_i16_bytes, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode,
    ClipTransform, ExportQuality, HumRemovalMode, TimelineClip, TimelineRenderPlan,
    VideoEncodingSettings, VideoExportSpec, VoiceCleanupSpec, AUDIO_SAMPLE_RATE,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_voice_cleanup_436_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp scenario dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_solid_video_plate(path: &Path) {
    let mut img = RgbaImage::new(320, 180);
    for px in img.pixels_mut() {
        *px = Rgba([34, 48, 72, 255]);
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write video plate png");
}

/// Deterministic LCG pseudo-random noise generator in `[-1.0, 1.0]` so broadband noise
/// floor measurements are 100% reproducible across macOS and Ubuntu CI.
struct DeterministicNoise {
    state: u64,
}

impl DeterministicNoise {
    fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    fn next_sample(&mut self) -> f64 {
        self.state = self
            .state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let bits = (self.state >> 11) as f64 / ((1_u64 << 53) as f64);
        bits * 2.0 - 1.0
    }
}

/// Synthesizes a realistic dirty interview WAV containing:
/// - 400 Hz speech fundamental tone (amplitude 0.24)
/// - 60 Hz West-Japan AC hum + 120 Hz 2nd harmonic (amplitude 0.22 / 0.08)
/// - 40 Hz wind rumble (amplitude 0.22)
/// - 7000 Hz sharp sibilance (amplitude 0.18)
/// - Broadband white background noise (amplitude 0.08)
fn write_dirty_interview_wav(path: &Path, duration_sec: f64, hum_hz: f64) {
    let sr = AUDIO_SAMPLE_RATE;
    let total_frames = (duration_sec * f64::from(sr)).round() as usize;
    let mut samples = Vec::with_capacity(total_frames * 2);
    let mut rng = DeterministicNoise::new(0x0436_CAFE_BABE_1234);

    for i in 0..total_frames {
        let t = i as f64 / f64::from(sr);
        let speech_400 = 0.24 * (2.0 * PI * 400.0 * t).sin();
        let hum_f0 = 0.22 * (2.0 * PI * hum_hz * t).sin();
        let hum_h2 = 0.08 * (2.0 * PI * (hum_hz * 2.0) * t).sin();
        let wind_40 = 0.22 * (2.0 * PI * 40.0 * t).sin();
        let sibilance_7k = 0.18 * (2.0 * PI * 7_000.0 * t).sin();
        let broadband_noise = 0.08 * rng.next_sample();

        let sample =
            (speech_400 + hum_f0 + hum_h2 + wind_40 + sibilance_7k + broadband_noise) as f32;
        samples.push(sample);
        samples.push(sample);
    }

    let wav_bytes = encode_stereo_f32_pcm_to_wav_i16_bytes(&samples, sr);
    fs::write(path, wav_bytes).expect("write dirty interview wav");
}

/// Synthesizes a pure single-tone stereo WAV (used to verify per-track isolation on BGM track).
fn write_pure_tone_wav(path: &Path, freq_hz: f64, amplitude: f64, duration_sec: f64) {
    let sr = AUDIO_SAMPLE_RATE;
    let total_frames = (duration_sec * f64::from(sr)).round() as usize;
    let mut samples = Vec::with_capacity(total_frames * 2);
    for i in 0..total_frames {
        let t = i as f64 / f64::from(sr);
        let v = (amplitude * (2.0 * PI * freq_hz * t).sin()) as f32;
        samples.push(v);
        samples.push(v);
    }
    let wav_bytes = encode_stereo_f32_pcm_to_wav_i16_bytes(&samples, sr);
    fs::write(path, wav_bytes).expect("write pure tone wav");
}

/// Decodes any exported MP4 or WAV file back into 48 kHz mono `f32` PCM via real `ffmpeg`.
fn decode_media_to_mono_pcm(media_path: &Path) -> Vec<f32> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let output = Command::new(&ffmpeg.path)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &media_path.to_string_lossy(),
            "-vn",
            "-ar",
            &AUDIO_SAMPLE_RATE.to_string(),
            "-ac",
            "1",
            "-c:a",
            "pcm_f32le",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .expect("invoke ffmpeg to decode audio");
    assert!(
        output.status.success(),
        "ffmpeg decode failed for '{}': {}",
        media_path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    output
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| f32::from_le_bytes(*chunk))
        .collect()
}

/// Exact single-frequency Goertzel/DFT projection magnitude in dBFS over steady-state tail.
fn measure_tone_db(mono_pcm: &[f32], freq_hz: f64, skip_sec: f64, end_margin_sec: f64) -> f64 {
    let sr = f64::from(AUDIO_SAMPLE_RATE);
    let start = ((skip_sec * sr).round() as usize).min(mono_pcm.len().saturating_sub(1));
    let end = mono_pcm
        .len()
        .saturating_sub((end_margin_sec * sr).round() as usize)
        .max(start + 1);
    let slice = &mono_pcm[start..end];
    let count = slice.len() as f64;
    let omega = 2.0 * PI * freq_hz / sr;
    let mut real = 0.0_f64;
    let mut imag = 0.0_f64;
    for (idx, &sample) in slice.iter().enumerate() {
        let angle = omega * (idx as f64);
        let s = f64::from(sample);
        real += s * angle.cos();
        imag -= s * angle.sin();
    }
    let amplitude = (2.0 * real.hypot(imag)) / count;
    20.0 * amplitude.max(1e-9).log10()
}

/// Measures average broadband spectral noise power (dBFS) across high-frequency noise-only
/// bins (9.5 kHz .. 14.5 kHz, avoiding all discrete test tones at 40/60/120/400/7000 Hz).
fn measure_broadband_noise_floor_db(mono_pcm: &[f32], skip_sec: f64, end_margin_sec: f64) -> f64 {
    let probe_freqs = [
        9_500.0, 10_200.0, 11_000.0, 11_800.0, 12_600.0, 13_400.0, 14_200.0,
    ];
    let mut power_sum = 0.0_f64;
    for freq in probe_freqs {
        let db = measure_tone_db(mono_pcm, freq, skip_sec, end_margin_sec);
        power_sum += 10_f64.powf(db / 10.0);
    }
    let avg_power = power_sum / (probe_freqs.len() as f64);
    10.0 * avg_power.max(1e-12).log10()
}

fn build_interview_clip(id: &str, source_path: &Path, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms: 0,
        duration_ms,
        source_in_ms: 0,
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

#[test]
fn scenario_1_voice_cleanup_mp4_wav_export_attenuation_and_sht_roundtrip() {
    let dir = TempDir::new("mp4_wav_roundtrip");
    let video_plate = dir.path("plate.png");
    let interview_wav = dir.path("dirty_interview.wav");
    write_solid_video_plate(&video_plate);
    write_dirty_interview_wav(&interview_wav, 2.0, 60.0);

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "音声クリア化書き出し検証".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let project_id = project.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "v1",
        build_interview_clip("clip_v1", &video_plate, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add video plate clip");
    app.add_timeline_clip(
        &project_id,
        "a_ambient",
        build_interview_clip("clip_voice", &interview_wav, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add dirty interview wav clip");

    // 1. Baseline MP4 & WAV export (NO voice cleanup)
    let baseline_mp4 = dir.path("baseline.mp4");
    let baseline_wav = dir.path("baseline.wav");
    app.export_video_with_encoding(
        &project_id,
        &VideoExportSpec {
            output_path: baseline_mp4.to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps: 24,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
        &VideoEncodingSettings {
            quality: ExportQuality::Draft,
            ..Default::default()
        },
    )
    .expect("export baseline mp4");
    app.export_audio_wav(&project_id, &baseline_wav, AudioMixPreset::FullMix)
        .expect("export baseline wav");

    // 2. Enable full Fairlight Voice Cleanup on `a_ambient` track:
    //    Wind Cut 120Hz + West JP 60Hz AC Hum Notch + De-Esser 7.0kHz (-8.0 dB) + Voice Isolation 65%
    let cleanup_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 65.0,
        rumble_cut_hz: 120,
        de_esser_reduction_db: 8.0,
        de_esser_freq_hz: 7_000,
        hum_removal_mode: HumRemovalMode::WestJp60Hz,
        clarity_boost_db: 1.5,
        bypassed: false,
    };
    let updated_seq = app
        .set_track_voice_cleanup(&project_id, "a_ambient", Some(cleanup_spec.clone()), "gui")
        .expect("set_track_voice_cleanup");
    assert_eq!(
        updated_seq.track_voice_cleanup("a_ambient"),
        Some(&cleanup_spec)
    );

    // Verify declarative FFmpeg filter plan reflects all active voice cleanup stages
    let plan = TimelineRenderPlan::from_sequence(
        &updated_seq,
        &VideoExportSpec {
            output_path: dir.path("plan.mp4").to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps: 24,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("plan video export");
    assert!(plan.filter_complex.contains("highpass=f=120:poles=2"));
    assert!(plan
        .filter_complex
        .contains("bandreject=f=60:width_type=q:width=10.0"));
    assert!(plan
        .filter_complex
        .contains("bandreject=f=120:width_type=q:width=14.0"));
    assert!(plan
        .filter_complex
        .contains("equalizer=f=7000:t=q:w=3.6:g=-8.00"));

    // 3. Save `.sht`, reload in a brand-new `ShitateyaApp`, and verify persistence!
    let sht_path = dir.path("interview_voice_cleanup.sht");
    let sht_path_str = sht_path.to_string_lossy().to_string();
    app.save_project_to_path(&project_id, &sht_path_str)
        .expect("save .sht project");

    let fresh_app = ShitateyaApp::new();
    let reopened = fresh_app
        .open_project_from_path(&sht_path_str, "gui")
        .expect("reopen .sht project in fresh app");
    let reopened_id = reopened.document.id.clone();
    let reopened_timeline = fresh_app
        .get_timeline(&reopened_id)
        .expect("get reopened timeline");
    assert_eq!(
        reopened_timeline.track_voice_cleanup("a_ambient"),
        Some(&cleanup_spec),
        "track_voice_cleanup must survive .sht save/reload intact"
    );

    // 4. Export Voice-Cleaned MP4 & WAV from the REOPENED `.sht` project!
    let cleaned_mp4 = dir.path("cleaned.mp4");
    let cleaned_wav = dir.path("cleaned.wav");
    fresh_app
        .export_video_with_encoding(
            &reopened_id,
            &VideoExportSpec {
                output_path: cleaned_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 180,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &VideoEncodingSettings {
                quality: ExportQuality::Draft,
                ..Default::default()
            },
        )
        .expect("export cleaned mp4");
    fresh_app
        .export_audio_wav(&reopened_id, &cleaned_wav, AudioMixPreset::FullMix)
        .expect("export cleaned wav");

    // 5. Decode BOTH MP4 and WAV exports back to PCM via ffmpeg and measure real band energy!
    for (format_label, base_path, clean_path) in [
        ("WAV", baseline_wav.as_path(), cleaned_wav.as_path()),
        ("MP4", baseline_mp4.as_path(), cleaned_mp4.as_path()),
    ] {
        let base_pcm = decode_media_to_mono_pcm(base_path);
        let clean_pcm = decode_media_to_mono_pcm(clean_path);
        assert!(
            base_pcm.len() > AUDIO_SAMPLE_RATE as usize,
            "{format_label} baseline PCM must contain > 1s audio"
        );
        assert!(
            clean_pcm.len() > AUDIO_SAMPLE_RATE as usize,
            "{format_label} cleaned PCM must contain > 1s audio"
        );

        let drop_60hz_db = measure_tone_db(&base_pcm, 60.0, 0.35, 0.2)
            - measure_tone_db(&clean_pcm, 60.0, 0.35, 0.2);
        let drop_40hz_db = measure_tone_db(&base_pcm, 40.0, 0.35, 0.2)
            - measure_tone_db(&clean_pcm, 40.0, 0.35, 0.2);
        let drop_7000hz_db = measure_tone_db(&base_pcm, 7_000.0, 0.35, 0.2)
            - measure_tone_db(&clean_pcm, 7_000.0, 0.35, 0.2);
        let speech_400hz_delta_db = (measure_tone_db(&clean_pcm, 400.0, 0.35, 0.2)
            - measure_tone_db(&base_pcm, 400.0, 0.35, 0.2))
        .abs();
        let broadband_drop_db = measure_broadband_noise_floor_db(&base_pcm, 0.35, 0.2)
            - measure_broadband_noise_floor_db(&clean_pcm, 0.35, 0.2);

        eprintln!(
            "[{format_label} Voice Cleanup Metrics] 60Hz hum drop: -{drop_60hz_db:.2} dB | 40Hz wind drop: -{drop_40hz_db:.2} dB | 7kHz sibilance drop: -{drop_7000hz_db:.2} dB | broadband HF noise drop: -{broadband_drop_db:.2} dB | 400Hz speech delta: {speech_400hz_delta_db:.2} dB"
        );

        assert!(
            drop_60hz_db >= 12.0,
            "{format_label}: expected 60Hz AC hum attenuation >= 12 dB, got {drop_60hz_db:.2} dB"
        );
        assert!(
            drop_40hz_db >= 10.0,
            "{format_label}: expected 40Hz wind rumble attenuation >= 10 dB, got {drop_40hz_db:.2} dB"
        );
        assert!(
            drop_7000hz_db >= 3.0,
            "{format_label}: expected 7000Hz sibilance attenuation >= 3 dB, got {drop_7000hz_db:.2} dB"
        );
        assert!(
            broadband_drop_db >= 2.0,
            "{format_label}: expected broadband noise floor drop >= 2 dB, got {broadband_drop_db:.2} dB"
        );
        assert!(
            speech_400hz_delta_db <= 3.0,
            "{format_label}: expected 400Hz speech band preserved within 3 dB, got {speech_400hz_delta_db:.2} dB"
        );
    }
}

#[test]
fn scenario_2_track_isolation_bypass_and_50hz_east_jp_notch() {
    let dir = TempDir::new("track_isolation_bypass");
    let bgm_60hz_wav = dir.path("bgm_60hz.wav");
    let voice_50hz_wav = dir.path("voice_50hz.wav");
    // BGM track carries 60Hz bass tone; Voice track carries 50Hz East-JP hum + 1kHz speech
    write_pure_tone_wav(&bgm_60hz_wav, 60.0, 0.4, 1.5);
    write_dirty_interview_wav(&voice_50hz_wav, 1.5, 50.0);

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "トラック分離・バイパス検証".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let project_id = project.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        build_interview_clip("clip_bgm", &bgm_60hz_wav, 1_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bgm clip");
    app.add_timeline_clip(
        &project_id,
        "a_ambient",
        build_interview_clip("clip_voice", &voice_50hz_wav, 1_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add voice clip");

    let base_bgm_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::MusicOnly)
        .expect("render baseline bgm");
    let base_voice_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::VoiceOnly)
        .expect("render baseline voice");

    // Apply 50Hz East-JP hum cleanup ONLY on `a_ambient`
    let mut voice_50hz_spec = VoiceCleanupSpec::from_preset("room_hum_50hz").expect("preset");
    app.set_track_voice_cleanup(
        &project_id,
        "a_ambient",
        Some(voice_50hz_spec.clone()),
        "gui",
    )
    .expect("set voice cleanup on a_ambient");

    // BGM track (`MusicOnly`) must be 100% bit-identical (zero leakage across tracks!)
    let after_bgm_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::MusicOnly)
        .expect("render bgm after a_ambient cleanup");
    assert_eq!(
        base_bgm_pcm.samples, after_bgm_pcm.samples,
        "Voice cleanup on a_ambient must NOT affect a_bgm track"
    );

    // Voice track (`VoiceOnly`) must strongly suppress 50Hz East-JP hum (>= 18 dB)
    let after_voice_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::VoiceOnly)
        .expect("render voice after 50Hz cleanup");
    let base_voice_mono: Vec<f32> = base_voice_pcm
        .samples
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| p[0])
        .collect();
    let after_voice_mono: Vec<f32> = after_voice_pcm
        .samples
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| p[0])
        .collect();
    let drop_50hz = measure_tone_db(&base_voice_mono, 50.0, 0.35, 0.15)
        - measure_tone_db(&after_voice_mono, 50.0, 0.35, 0.15);
    assert!(
        drop_50hz >= 18.0,
        "Expected 50Hz East-JP hum drop >= 18 dB, got {drop_50hz:.2} dB"
    );

    // Bypassing (`bypassed = true`) must restore bit-identical baseline PCM!
    voice_50hz_spec.bypassed = true;
    app.set_track_voice_cleanup(&project_id, "a_ambient", Some(voice_50hz_spec), "gui")
        .expect("set bypassed voice cleanup");
    let bypassed_voice_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::VoiceOnly)
        .expect("render bypassed voice");
    assert_eq!(
        base_voice_pcm.samples, bypassed_voice_pcm.samples,
        "bypassed=true must be bit-identical to baseline"
    );

    // Master bus cleanup applies across all tracks when set on `"master"`
    let master_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 0.0,
        rumble_cut_hz: 0,
        de_esser_reduction_db: 0.0,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::WestJp60Hz,
        clarity_boost_db: 0.0,
        bypassed: false,
    };
    app.set_track_voice_cleanup(&project_id, "master", Some(master_spec), "gui")
        .expect("set master voice cleanup");
    let master_bgm_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::MusicOnly)
        .expect("render master cleaned bgm");
    let base_bgm_mono: Vec<f32> = base_bgm_pcm
        .samples
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| p[0])
        .collect();
    let master_bgm_mono: Vec<f32> = master_bgm_pcm
        .samples
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| p[0])
        .collect();
    let master_drop_60hz = measure_tone_db(&base_bgm_mono, 60.0, 0.35, 0.15)
        - measure_tone_db(&master_bgm_mono, 60.0, 0.35, 0.15);
    assert!(
        master_drop_60hz >= 18.0,
        "Master bus 60Hz hum notch must attenuate 60Hz >= 18 dB, got {master_drop_60hz:.2} dB"
    );
}
