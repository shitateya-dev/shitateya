//! 利用者シナリオ: 音声オートメーション・信号解析と 3D 反転・発光境界・視点・検証の品質保証 (Issue #609)

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::features::audio_dsp::adapters::FfmpegAudioProcessor;
use shitateya_core::features::audio_dsp::application::ports::{
    AudioAnalysisWindow, AudioProcessRequest, AudioProcessorPort,
};
use shitateya_core::features::audio_dsp::domain::{
    analyze_pcm_signal, build_ffmpeg_audio_filter_chain, AudioDspChain, AutomationCurve,
    AutomationPoint,
};
use shitateya_core::features::scene3d::domain::{
    create_cube_mesh, render_scene_frame, render_single_mesh_into, AlphaMode, AlphaMode3D,
    AmbientLight, BackgroundMode, Camera3D, ColorRgb, ColorRgba, DepthOfFieldConfig,
    DirectionalLight, LightingRig, Material3D, Mesh3D, MeshMaterial3D, MeshTexture3D,
    RasterScratch, RenderSettings, Scene3D, Scene3DError, SceneObject3D, SingleMeshRenderParams,
    Transform3D, Vec2, Vec3, Vertex3D,
};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa609_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp dir created");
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

fn write_stereo_sine_wav(path: &Path, sample_rate: u32, duration_sec: f64, freq_hz: f64) {
    let frames = (duration_sec * f64::from(sample_rate)).round() as usize;
    let channels: u16 = 2;
    let bits_per_sample: u16 = 16;
    let block_align = channels * (bits_per_sample / 8);
    let data_bytes = (frames * usize::from(block_align)) as u32;
    let byte_rate = sample_rate * u32::from(block_align);

    let mut bytes = Vec::with_capacity(44 + data_bytes as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    bytes.extend_from_slice(b"WAVE");
    bytes.extend_from_slice(b"fmt ");
    bytes.extend_from_slice(&16_u32.to_le_bytes());
    bytes.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    bytes.extend_from_slice(&channels.to_le_bytes());
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    bytes.extend_from_slice(&byte_rate.to_le_bytes());
    bytes.extend_from_slice(&block_align.to_le_bytes());
    bytes.extend_from_slice(&bits_per_sample.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_bytes.to_le_bytes());

    let amp = 0.5_f64;
    for i in 0..frames {
        let t = i as f64 / f64::from(sample_rate);
        let s = (amp * (2.0 * PI * freq_hz * t).sin() * 32767.0).round() as i16;
        let sb = s.to_le_bytes();
        bytes.extend_from_slice(&sb);
        bytes.extend_from_slice(&sb);
    }
    fs::write(path, bytes).expect("wav written");
}

fn max_if_nesting_depth(expr: &str) -> usize {
    let bytes = expr.as_bytes();
    let mut stack: Vec<bool> = Vec::new();
    let mut current_if_depth = 0_usize;
    let mut max_depth = 0_usize;

    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'(' {
            let is_if = i >= 2
                && &bytes[i - 2..i] == b"if"
                && (i == 2 || !bytes[i - 3].is_ascii_alphanumeric());
            stack.push(is_if);
            if is_if {
                current_if_depth += 1;
                max_depth = max_depth.max(current_if_depth);
            }
        } else if bytes[i] == b')' {
            if let Some(was_if) = stack.pop() {
                if was_if {
                    current_if_depth = current_if_depth.saturating_sub(1);
                }
            }
        }
        i += 1;
    }
    max_depth
}

fn build_front_quad_mesh(double_sided: bool, name: &str) -> Mesh3D {
    let vertices = vec![
        Vertex3D::new(
            Vec3::new(-1.0, -1.0, 0.0),
            Vec3::UNIT_Z,
            Vec2::new(0.0, 0.0),
        ),
        Vertex3D::new(Vec3::new(1.0, -1.0, 0.0), Vec3::UNIT_Z, Vec2::new(1.0, 0.0)),
        Vertex3D::new(Vec3::new(1.0, 1.0, 0.0), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
        Vertex3D::new(Vec3::new(-1.0, 1.0, 0.0), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
    ];
    let indices = vec![0, 1, 2, 0, 2, 3];
    let mut mesh = Mesh3D::new(name, vertices, indices);
    mesh.materials = vec![MeshMaterial3D {
        base_color: ColorRgba::new(0.75, 0.78, 0.82, 1.0),
        metallic: 0.0,
        roughness: 0.65,
        emissive: ColorRgb::BLACK,
        double_sided,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Opaque,
        emissive_factor: [0.0, 0.0, 0.0],
    }];
    mesh.triangle_materials = vec![Some(0), Some(0)];
    mesh
}

fn assert_matrix_orthonormal_right_handed(
    view: &shitateya_core::features::scene3d::domain::Mat4,
    label: &str,
) {
    let r = Vec3::new(view.cols[0][0], view.cols[1][0], view.cols[2][0]);
    let u = Vec3::new(view.cols[0][1], view.cols[1][1], view.cols[2][1]);
    let b = Vec3::new(view.cols[0][2], view.cols[1][2], view.cols[2][2]);

    assert!(
        r.is_finite() && u.is_finite() && b.is_finite(),
        "{label}: basis not finite"
    );
    assert!(
        (r.length() - 1.0).abs() < 1e-4,
        "{label}: |right| = {}",
        r.length()
    );
    assert!(
        (u.length() - 1.0).abs() < 1e-4,
        "{label}: |up| = {}",
        u.length()
    );
    assert!(
        (b.length() - 1.0).abs() < 1e-4,
        "{label}: |back| = {}",
        b.length()
    );
    assert!(r.dot(u).abs() < 1e-4, "{label}: r.u = {}", r.dot(u));
    assert!(r.dot(b).abs() < 1e-4, "{label}: r.b = {}", r.dot(b));
    assert!(u.dot(b).abs() < 1e-4, "{label}: u.b = {}", u.dot(b));
    let det = r.dot(u.cross(b));
    assert!(
        (det - 1.0).abs() < 1e-4,
        "{label}: signed determinant must be +1.0 (right-handed), got {det}"
    );
}

#[test]
fn s1_many_automation_keyframes_volume_and_pan_succeed_and_match_curve() {
    assert!(
        FfmpegAudioProcessor::is_ffmpeg_available(),
        "ffmpeg must be available for real audio DSP scenario test"
    );

    let tmp = TempDir::new("s1_auto");
    let sr = 48_000_u32;
    let in_wav = tmp.path("in.wav");
    write_stereo_sine_wav(&in_wav, sr, 2.4, 440.0);

    // 120 points spanning 200ms..=2200ms so t < t_first and t > t_last are both exercised.
    let n = 120_usize;
    let vol_points: Vec<AutomationPoint> = (0..n)
        .map(|i| {
            let frac = i as f64 / (n - 1) as f64;
            let time_ms = 200 + (frac * 2000.0).round() as u64;
            let value = -12.0 + 12.0 * frac;
            AutomationPoint { time_ms, value }
        })
        .collect();
    let pan_points: Vec<AutomationPoint> = (0..n)
        .map(|i| {
            let frac = i as f64 / (n - 1) as f64;
            let time_ms = 200 + (frac * 2000.0).round() as u64;
            let value = -1.0 + 2.0 * frac;
            AutomationPoint { time_ms, value }
        })
        .collect();

    let vol_curve = AutomationCurve::new(vol_points);
    let pan_curve = AutomationCurve::new(pan_points);

    // Verify logarithmic `if(` nesting depth for N=120 and N=256.
    let mut vol_only = AudioDspChain {
        sample_rate_hz: sr,
        volume_automation: vol_curve.clone(),
        ..AudioDspChain::default()
    };
    let vol_plan = build_ffmpeg_audio_filter_chain(&vol_only).expect("vol plan");
    let vol_expr = vol_plan.filter_chain.as_deref().expect("vol filter chain");
    let vol_depth = max_if_nesting_depth(vol_expr);
    let max_allowed_120 = (n as f64).log2().ceil() as usize + 2;
    assert!(
        vol_depth <= max_allowed_120,
        "volume_automation(N=120) if() nesting depth {vol_depth} exceeds {max_allowed_120}"
    );

    let pan_only = AudioDspChain {
        sample_rate_hz: sr,
        pan_automation: pan_curve.clone(),
        ..AudioDspChain::default()
    };
    let pan_plan = build_ffmpeg_audio_filter_chain(&pan_only).expect("pan plan");
    let pan_expr = pan_plan.filter_chain.as_deref().expect("pan filter chain");
    let pan_depth = max_if_nesting_depth(pan_expr);
    assert!(
        pan_depth <= max_allowed_120,
        "pan_automation(N=120) if() nesting depth {pan_depth} exceeds {max_allowed_120}"
    );

    // Also check N=256 nesting depth.
    let pts_256: Vec<AutomationPoint> = (0..256)
        .map(|i| AutomationPoint {
            time_ms: i as u64 * 10,
            value: -1.0 + 2.0 * (i as f64 / 255.0),
        })
        .collect();
    vol_only.pan_automation = AutomationCurve::new(pts_256);
    let plan_256 = build_ffmpeg_audio_filter_chain(&vol_only).expect("plan 256");
    let pan_256_depth = max_if_nesting_depth(&plan_256.filters.last().cloned().unwrap_or_default());
    let max_allowed_256 = (256_f64).log2().ceil() as usize + 2;
    assert!(
        pan_256_depth <= max_allowed_256,
        "pan_automation(N=256) if() nesting depth {pan_256_depth} exceeds {max_allowed_256}"
    );

    let proc = FfmpegAudioProcessor;

    // 1. Volume 120-point real FFmpeg execution + clamp/slope check.
    let vol_wav = tmp.path("vol_120.wav");
    proc.process_audio(&AudioProcessRequest {
        input_path: in_wav.to_string_lossy().into_owned(),
        output_path: vol_wav.to_string_lossy().into_owned(),
        filter_chain: vol_plan.filter_chain.clone(),
        sample_rate_hz: sr,
    })
    .expect("120-point volume automation must succeed in real FFmpeg");

    let measure_rms = |path: &Path, start: f64, end: f64| {
        let rep = proc
            .analyze_audio(
                &path.to_string_lossy(),
                Some(AudioAnalysisWindow {
                    start_sec: Some(start),
                    end_sec: Some(end),
                }),
            )
            .expect("window analysis ok");
        assert!(rep.rms_db.is_finite() && rep.peak_db.is_finite());
        rep
    };

    let w_pre = measure_rms(&vol_wav, 0.02, 0.16);
    let w_q1 = measure_rms(&vol_wav, 0.65, 0.75);
    let w_mid = measure_rms(&vol_wav, 1.15, 1.25);
    let w_q3 = measure_rms(&vol_wav, 1.65, 1.75);
    let w_post = measure_rms(&vol_wav, 2.24, 2.38);

    // Check monotonic increase across slope and end-to-end gain delta matching evaluate_at_ms.
    assert!(
        w_pre.rms_db < w_q1.rms_db
            && w_q1.rms_db < w_mid.rms_db
            && w_mid.rms_db < w_q3.rms_db
            && w_q3.rms_db < w_post.rms_db,
        "expected monotonic volume slope: pre={}, q1={}, mid={}, q3={}, post={}",
        w_pre.rms_db,
        w_q1.rms_db,
        w_mid.rms_db,
        w_q3.rms_db,
        w_post.rms_db
    );
    let expected_span =
        vol_curve.evaluate_at_ms(2300).unwrap() - vol_curve.evaluate_at_ms(100).unwrap();
    let actual_span = w_post.rms_db - w_pre.rms_db;
    assert!(
        actual_span >= 6.0 && (actual_span - expected_span).abs() <= 2.5,
        "volume span mismatch: actual={actual_span:.2}dB expected={expected_span:.2}dB"
    );
    for (ms, measured) in [
        (100_u64, &w_pre),
        (700, &w_q1),
        (1200, &w_mid),
        (1700, &w_q3),
    ] {
        let exp_rel =
            vol_curve.evaluate_at_ms(ms).unwrap() - vol_curve.evaluate_at_ms(2300).unwrap();
        let act_rel = measured.rms_db - w_post.rms_db;
        assert!(
            (act_rel - exp_rel).abs() <= 2.5,
            "volume @ {ms}ms mismatch: act_rel={act_rel:.2}dB exp_rel={exp_rel:.2}dB"
        );
    }

    // 2. Pan 120-point real FFmpeg execution + clamp/crossfade check.
    let pan_wav = tmp.path("pan_120.wav");
    proc.process_audio(&AudioProcessRequest {
        input_path: in_wav.to_string_lossy().into_owned(),
        output_path: pan_wav.to_string_lossy().into_owned(),
        filter_chain: pan_plan.filter_chain.clone(),
        sample_rate_hz: sr,
    })
    .expect("120-point pan automation must succeed in real FFmpeg");

    let p_pre = measure_rms(&pan_wav, 0.02, 0.16);
    let p_mid = measure_rms(&pan_wav, 1.15, 1.25);
    let p_post = measure_rms(&pan_wav, 2.24, 2.38);
    let (pl, pr) = (p_pre.left_rms_db.unwrap(), p_pre.right_rms_db.unwrap());
    assert!(
        pl - pr >= 12.0,
        "expected hard left before t_first: L={pl:.2}, R={pr:.2}"
    );
    let (ml, mr) = (p_mid.left_rms_db.unwrap(), p_mid.right_rms_db.unwrap());
    assert!(
        (ml - mr).abs() <= 3.0,
        "expected centered mid pan: L={ml:.2}, R={mr:.2}"
    );
    let (rl, rr) = (p_post.left_rms_db.unwrap(), p_post.right_rms_db.unwrap());
    assert!(
        rr - rl >= 12.0,
        "expected hard right after t_last: L={rl:.2}, R={rr:.2}"
    );

    // 3. Combined volume + pan (120 points each) simultaneously.
    let both_chain = AudioDspChain {
        sample_rate_hz: sr,
        volume_automation: vol_curve,
        pan_automation: pan_curve,
        ..AudioDspChain::default()
    };
    let both_plan = build_ffmpeg_audio_filter_chain(&both_chain).expect("both plan");
    let both_wav = tmp.path("both_120.wav");
    proc.process_audio(&AudioProcessRequest {
        input_path: in_wav.to_string_lossy().into_owned(),
        output_path: both_wav.to_string_lossy().into_owned(),
        filter_chain: both_plan.filter_chain.clone(),
        sample_rate_hz: sr,
    })
    .expect("simultaneous 120-point volume + pan must succeed");

    let b_pre = measure_rms(&both_wav, 0.02, 0.16);
    let b_post = measure_rms(&both_wav, 2.24, 2.38);
    assert!(b_post.rms_db - b_pre.rms_db >= 6.0);
    assert!(b_pre.left_rms_db.unwrap() - b_pre.right_rms_db.unwrap() >= 12.0);
    assert!(b_post.right_rms_db.unwrap() - b_post.left_rms_db.unwrap() >= 12.0);
    assert!(b_pre.rms_db > -100.0 && b_post.rms_db > -100.0);

    // 4. Flat 120-point curve (all identical values) succeeds cleanly.
    let flat_pts: Vec<AutomationPoint> = (0..120)
        .map(|i| AutomationPoint {
            time_ms: i as u64 * 15,
            value: -6.0,
        })
        .collect();
    let flat_chain = AudioDspChain {
        sample_rate_hz: sr,
        volume_automation: AutomationCurve::new(flat_pts),
        ..AudioDspChain::default()
    };
    let flat_plan = build_ffmpeg_audio_filter_chain(&flat_chain).expect("flat plan");
    let flat_wav = tmp.path("flat_120.wav");
    proc.process_audio(&AudioProcessRequest {
        input_path: in_wav.to_string_lossy().into_owned(),
        output_path: flat_wav.to_string_lossy().into_owned(),
        filter_chain: flat_plan.filter_chain.clone(),
        sample_rate_hz: sr,
    })
    .expect("flat 120-point curve must succeed");
    let flat_rep = proc
        .analyze_audio(&flat_wav.to_string_lossy(), None)
        .expect("flat analyze");
    assert!(flat_rep.rms_db.is_finite() && flat_rep.rms_db > -60.0);
}

#[test]
fn s2_pcm_analysis_handles_non_finite_samples_and_nyquist_band_bounds() {
    let sr = 48_000_u32;
    let frames = 8_192_usize;
    let mut clean_stereo = Vec::with_capacity(frames * 2);
    let mut clean_mono = Vec::with_capacity(frames);
    for i in 0..frames {
        let s = (0.5 * (2.0 * PI * 1_000.0 * i as f64 / f64::from(sr)).sin()) as f32;
        clean_stereo.push(s);
        clean_stereo.push(s);
        clean_mono.push(s);
    }

    let base_stereo = analyze_pcm_signal(&clean_stereo, sr, 2);
    let base_mono = analyze_pcm_signal(&clean_mono, sr, 1);

    let assert_all_finite =
        |rep: &shitateya_core::features::audio_dsp::domain::PcmSignalAnalysis,
         is_stereo: bool,
         label: &str| {
            assert!(
                rep.rms_db.is_finite(),
                "{label}: rms_db not finite: {}",
                rep.rms_db
            );
            assert!(
                rep.peak_db.is_finite(),
                "{label}: peak_db not finite: {}",
                rep.peak_db
            );
            if is_stereo {
                let l = rep
                    .left_rms_db
                    .expect("left_rms_db must be Some for stereo");
                let r = rep
                    .right_rms_db
                    .expect("right_rms_db must be Some for stereo");
                assert!(
                    l.is_finite() && r.is_finite(),
                    "{label}: L/R not finite: {l}, {r}"
                );
            }
            for band in &rep.spectrum_bands {
                assert!(
                    band.energy_db.is_finite(),
                    "{label}: band {} not finite: {}",
                    band.label,
                    band.energy_db
                );
            }
            if let Some(dom) = rep.dominant_frequency_hz {
                assert!(
                    dom.is_finite(),
                    "{label}: dominant_frequency_hz not finite: {dom}"
                );
            }
        };

    // Stereo both-channel corruption
    let mut both = clean_stereo.clone();
    both[100] = f32::NAN;
    both[101] = f32::INFINITY;
    both[200] = f32::NEG_INFINITY;
    both[201] = f32::NAN;
    let rep_both = analyze_pcm_signal(&both, sr, 2);
    assert_all_finite(&rep_both, true, "stereo_both");
    assert!((rep_both.rms_db - base_stereo.rms_db).abs() <= 3.0);
    assert!((rep_both.peak_db - base_stereo.peak_db).abs() <= 3.0);
    assert!((rep_both.left_rms_db.unwrap() - base_stereo.left_rms_db.unwrap()).abs() <= 3.0);
    assert!((rep_both.right_rms_db.unwrap() - base_stereo.right_rms_db.unwrap()).abs() <= 3.0);
    assert!((rep_both.dominant_frequency_hz.unwrap() - 1_000.0).abs() <= 15.0);

    // Stereo single-channel corruption (L only, R only)
    for (ch, label) in [(0usize, "left_only"), (1usize, "right_only")] {
        let mut one = clean_stereo.clone();
        one[128 * 2 + ch] = f32::NAN;
        one[256 * 2 + ch] = f32::INFINITY;
        let rep = analyze_pcm_signal(&one, sr, 2);
        assert_all_finite(&rep, true, label);
        assert!((rep.left_rms_db.unwrap() - base_stereo.left_rms_db.unwrap()).abs() <= 3.0);
        assert!((rep.right_rms_db.unwrap() - base_stereo.right_rms_db.unwrap()).abs() <= 3.0);
        assert!((rep.dominant_frequency_hz.unwrap() - 1_000.0).abs() <= 15.0);
    }

    // Mono corruption
    let mut mono_bad = clean_mono.clone();
    mono_bad[50] = f32::NAN;
    mono_bad[150] = f32::INFINITY;
    mono_bad[250] = f32::NEG_INFINITY;
    let rep_mono = analyze_pcm_signal(&mono_bad, sr, 1);
    assert_all_finite(&rep_mono, false, "mono_bad");
    assert!((rep_mono.rms_db - base_mono.rms_db).abs() <= 3.0);
    assert!((rep_mono.peak_db - base_mono.peak_db).abs() <= 3.0);
    assert!((rep_mono.dominant_frequency_hz.unwrap() - 1_000.0).abs() <= 15.0);

    // All non-finite input (stereo and mono)
    let all_bad_stereo = vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::NAN];
    let rep_all_s = analyze_pcm_signal(&all_bad_stereo, sr, 2);
    assert_eq!(rep_all_s.rms_db, -120.0);
    assert_eq!(rep_all_s.peak_db, -120.0);
    assert_eq!(rep_all_s.left_rms_db, Some(-120.0));
    assert_eq!(rep_all_s.right_rms_db, Some(-120.0));
    assert!(rep_all_s
        .spectrum_bands
        .iter()
        .all(|b| b.energy_db == -120.0));
    assert_eq!(rep_all_s.dominant_frequency_hz, None);

    let all_bad_mono = vec![f32::NAN; 64];
    let rep_all_m = analyze_pcm_signal(&all_bad_mono, sr, 1);
    assert_eq!(rep_all_m.rms_db, -120.0);
    assert_eq!(rep_all_m.peak_db, -120.0);
    assert!(rep_all_m
        .spectrum_bands
        .iter()
        .all(|b| b.energy_db == -120.0));
    assert_eq!(rep_all_m.dominant_frequency_hz, None);

    // Helper for band lookup
    let band_db = |rep: &shitateya_core::features::audio_dsp::domain::PcmSignalAnalysis,
                   name: &str| {
        rep.spectrum_bands
            .iter()
            .find(|b| b.label == name)
            .unwrap()
            .energy_db
    };

    // 16 kHz (Nyquist 8 kHz) with energy near Nyquist (7,990 Hz).
    let sig_16k: Vec<f32> = (0..8_192)
        .map(|i| (0.5 * (2.0 * PI * 7_990.0 * i as f64 / 16_000.0).sin()) as f32)
        .collect();
    let rep_16k = analyze_pcm_signal(&sig_16k, 16_000, 1);
    assert_eq!(
        band_db(&rep_16k, "Air"),
        -120.0,
        "16kHz Air band (10-18kHz) must not report phantom Nyquist energy"
    );
    assert!(
        band_db(&rep_16k, "Brilliance") > -20.0,
        "16kHz Brilliance band (5-8kHz) must still capture 7.99kHz energy"
    );

    // Exact boundary: 20 kHz (Nyquist == 10,000 Hz == Air.low_hz). Use cosine so Nyquist bin has full energy!
    let sig_20k: Vec<f32> = (0..8_192)
        .map(|i| (0.5 * (2.0 * PI * 10_000.0 * i as f64 / 20_000.0).cos()) as f32)
        .collect();
    let rep_20k = analyze_pcm_signal(&sig_20k, 20_000, 1);
    assert_eq!(
        band_db(&rep_20k, "Air"),
        -120.0,
        "20kHz Air band (low_hz == Nyquist == 10kHz) must be -120.0 dB"
    );

    // 8 kHz (Nyquist 4 kHz) with energy at 3,800 Hz.
    let sig_8k: Vec<f32> = (0..8_192)
        .map(|i| (0.5 * (2.0 * PI * 3_800.0 * i as f64 / 8_000.0).sin()) as f32)
        .collect();
    let rep_8k = analyze_pcm_signal(&sig_8k, 8_000, 1);
    assert_eq!(band_db(&rep_8k, "Brilliance"), -120.0);
    assert_eq!(band_db(&rep_8k, "Air"), -120.0);
    assert!(band_db(&rep_8k, "Presence") > -20.0);

    // Regression: 48 kHz with 12 kHz tone must report Air energy.
    let sig_48k: Vec<f32> = (0..8_192)
        .map(|i| (0.5 * (2.0 * PI * 12_000.0 * i as f64 / 48_000.0).sin()) as f32)
        .collect();
    let rep_48k = analyze_pcm_signal(&sig_48k, 48_000, 1);
    assert!(band_db(&rep_48k, "Air") > -20.0);
}

#[test]
fn s3_negative_scale_objects_preserve_front_face_culling_and_lighting() {
    let settings = RenderSettings {
        width: 96,
        height: 96,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    let render_with = |mesh: Mesh3D, scale: Vec3, light_dir: Vec3, double_sided: bool| {
        let mut scene = Scene3D::new();
        scene.camera = Camera3D {
            position: Vec3::new(0.0, 0.0, 4.5),
            target: Vec3::ZERO,
            up: Vec3::UNIT_Y,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        };
        scene.lighting = LightingRig {
            ambient: AmbientLight {
                color: ColorRgb::WHITE,
                intensity: 0.1,
            },
            directional_lights: vec![DirectionalLight {
                direction: light_dir,
                color: ColorRgb::WHITE,
                intensity: 1.5,
                enabled: true,
            }],
            point_lights: Vec::new(),
            ..LightingRig::default()
        };
        let mut obj = SceneObject3D::new("obj", "Obj", mesh);
        obj.transform.scale = scale;
        obj.material = Material3D {
            base_color: ColorRgba::new(0.75, 0.78, 0.82, 1.0),
            metallic: 0.0,
            roughness: 0.65,
            emissive: ColorRgb::BLACK,
            double_sided,
        };
        obj.use_mesh_materials = false;
        scene.add_object(obj);
        render_scene_frame(&scene, 0.0, &settings).expect("render ok")
    };

    // 1. Single-sided +Z quad: positive, X-flipped, Y-flipped, Z-flipped (must cull!).
    let q_pos = render_with(
        build_front_quad_mesh(false, "q"),
        Vec3::ONE,
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let q_neg_x = render_with(
        build_front_quad_mesh(false, "q"),
        Vec3::new(-1.0, 1.0, 1.0),
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let q_neg_y = render_with(
        build_front_quad_mesh(false, "q"),
        Vec3::new(1.0, -1.0, 1.0),
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let q_neg_z = render_with(
        build_front_quad_mesh(false, "q"),
        Vec3::new(1.0, 1.0, -1.0),
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let q_even = render_with(
        build_front_quad_mesh(false, "q"),
        Vec3::new(-1.0, -1.0, 1.0),
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );

    let base_count = q_pos.opaque_pixel_count(0) as f32;
    assert!(base_count > 100.0);
    for (img, label) in [
        (&q_neg_x, "neg_x"),
        (&q_neg_y, "neg_y"),
        (&q_even, "even_xy"),
    ] {
        let count = img.opaque_pixel_count(0) as f32;
        assert!(
            (count - base_count).abs() <= base_count * 0.02,
            "single-sided quad {label} count={count} vs base={base_count}"
        );
        assert_eq!(
            img.pixel(48, 48)[3],
            255,
            "single-sided quad {label} center missing"
        );
    }
    assert_eq!(
        q_neg_z.opaque_pixel_count(0),
        0,
        "single-sided +Z quad scaled by (1,1,-1) faces -Z and MUST be backface-culled"
    );

    // 2. Closed single-sided cube with (-1,-1,-1) and (1,1,-1) must stay visible and match base.
    let c_pos = render_with(
        create_cube_mesh(1.5),
        Vec3::ONE,
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let c_neg_all = render_with(
        create_cube_mesh(1.5),
        Vec3::new(-1.0, -1.0, -1.0),
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let c_neg_z = render_with(
        create_cube_mesh(1.5),
        Vec3::new(1.0, 1.0, -1.0),
        Vec3::new(0.0, 0.0, -1.0),
        false,
    );
    let c_base_cnt = c_pos.opaque_pixel_count(0) as f32;
    let c_base_lum = c_pos.mean_luminance_of_opaque(0);
    for (img, label) in [(&c_neg_all, "cube_neg_all"), (&c_neg_z, "cube_neg_z")] {
        let cnt = img.opaque_pixel_count(0) as f32;
        let lum = img.mean_luminance_of_opaque(0);
        assert!(
            (cnt - c_base_cnt).abs() <= c_base_cnt * 0.02,
            "{label} count mismatch"
        );
        assert!(
            (lum - c_base_lum).abs() <= 2.0,
            "{label} lum={lum:.2} vs base={c_base_lum:.2}"
        );
    }

    // 3. Double-sided quad with front light and angled light (detects double-flipped normals!).
    let d_front_pos = render_with(
        build_front_quad_mesh(true, "d"),
        Vec3::ONE,
        Vec3::new(0.0, 0.0, -1.0),
        true,
    );
    let d_front_neg_x = render_with(
        build_front_quad_mesh(true, "d"),
        Vec3::new(-1.0, 1.0, 1.0),
        Vec3::new(0.0, 0.0, -1.0),
        true,
    );
    let d_front_neg_y = render_with(
        build_front_quad_mesh(true, "d"),
        Vec3::new(1.0, -1.0, 1.0),
        Vec3::new(0.0, 0.0, -1.0),
        true,
    );
    let d_base_lum = d_front_pos.mean_luminance_of_opaque(0);
    for (img, label) in [(&d_front_neg_x, "ds_neg_x"), (&d_front_neg_y, "ds_neg_y")] {
        let lum = img.mean_luminance_of_opaque(0);
        assert!(
            (lum - d_base_lum).abs() <= 2.0,
            "{label} lum={lum:.2} vs base={d_base_lum:.2}"
        );
    }

    let d_angled_pos = render_with(
        build_front_quad_mesh(true, "da"),
        Vec3::ONE,
        Vec3::new(-0.6, 0.0, -0.8),
        true,
    );
    let d_angled_neg_x = render_with(
        build_front_quad_mesh(true, "da"),
        Vec3::new(-1.0, 1.0, 1.0),
        Vec3::new(-0.6, 0.0, -0.8),
        true,
    );
    assert!(
        (d_angled_pos.mean_luminance_of_opaque(0) - d_angled_neg_x.mean_luminance_of_opaque(0))
            .abs()
            <= 2.0,
        "angled light luminance must match on X-mirrored double-sided quad"
    );

    // 4. Mask & Blend alpha modes render visibly under negative X scale.
    for mode in [AlphaMode3D::Mask(0.5), AlphaMode3D::Blend] {
        let mut mesh = build_front_quad_mesh(false, "am");
        mesh.materials[0].alpha_mode = mode;
        mesh.materials[0].base_color.a = if matches!(mode, AlphaMode3D::Blend) {
            0.6
        } else {
            1.0
        };
        let mut scene = Scene3D::new();
        scene.camera.position = Vec3::new(0.0, 0.0, 4.5);
        let mut obj = SceneObject3D::new("am_obj", "AM", mesh);
        obj.transform.scale = Vec3::new(-1.0, 1.0, 1.0);
        scene.add_object(obj);
        let img = render_scene_frame(&scene, 0.0, &settings).expect("alpha mode render ok");
        assert!(
            img.opaque_pixel_count(0) > 100,
            "alpha mode {mode:?} disappeared under negative scale"
        );
    }
}

#[test]
fn s4_ss2_seam_fast_path_respects_emissive_and_texture_differences() {
    let settings_ss2 = RenderSettings {
        width: 64,
        height: 64,
        background: BackgroundMode::Solid {
            color: ColorRgba::new(0.0, 0.0, 0.0, 1.0),
        },
        alpha_mode: AlphaMode::Straight,
        supersample: 2,
    };
    let settings_ref = RenderSettings {
        width: 128,
        height: 128,
        background: settings_ss2.background,
        alpha_mode: settings_ss2.alpha_mode,
        supersample: 1,
    };

    let render_split_quad = |mat_tl: MeshMaterial3D,
                             mat_br: MeshMaterial3D,
                             textures: Vec<MeshTexture3D>,
                             settings: RenderSettings| {
        // Two smooth coplanar triangles meeting cleanly along the y = x diagonal.
        let vertices = vec![
            Vertex3D::new(
                Vec3::new(-2.0, -2.0, 0.0),
                Vec3::UNIT_Z,
                Vec2::new(0.0, 0.0),
            ),
            Vertex3D::new(Vec3::new(2.0, 2.0, 0.0), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
            Vertex3D::new(Vec3::new(-2.0, 2.0, 0.0), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
            Vertex3D::new(
                Vec3::new(-2.0, -2.0, 0.0),
                Vec3::UNIT_Z,
                Vec2::new(0.0, 0.0),
            ),
            Vertex3D::new(Vec3::new(2.0, -2.0, 0.0), Vec3::UNIT_Z, Vec2::new(1.0, 0.0)),
            Vertex3D::new(Vec3::new(2.0, 2.0, 0.0), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
        ];
        let indices = vec![0, 1, 2, 3, 4, 5];
        let mut mesh = Mesh3D::new("split", vertices, indices);
        mesh.materials = vec![mat_tl, mat_br];
        mesh.triangle_materials = vec![Some(0), Some(1)];
        mesh.textures = textures;

        let mut scene = Scene3D::new();
        scene.camera = Camera3D {
            position: Vec3::new(0.0, 0.0, 4.0),
            target: Vec3::new(0.05, 0.07, 0.0),
            up: Vec3::UNIT_Y,
            fov_y_deg: 60.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        };
        scene.lighting = LightingRig {
            ambient: AmbientLight {
                color: ColorRgb::WHITE,
                intensity: 0.2,
            },
            directional_lights: vec![DirectionalLight {
                direction: Vec3::new(0.0, 0.0, -1.0),
                color: ColorRgb::WHITE,
                intensity: 0.5,
                enabled: true,
            }],
            point_lights: Vec::new(),
            ..LightingRig::default()
        };
        let obj = SceneObject3D::new("split_obj", "Split", mesh);
        scene.add_object(obj);
        render_scene_frame(&scene, 0.0, &settings).expect("render split quad")
    };

    let assert_matches_4_subpixel_ref = |mat_tl: MeshMaterial3D,
                                         mat_br: MeshMaterial3D,
                                         textures: Vec<MeshTexture3D>,
                                         label: &str| {
        let img = render_split_quad(mat_tl, mat_br, textures.clone(), settings_ss2);
        let hi = render_split_quad(mat_tl, mat_br, textures, settings_ref);

        let mut mixed_count = 0_usize;
        for y in 0..64_u32 {
            for x in 0..64_u32 {
                let s00 = hi.pixel(x * 2, y * 2);
                let s10 = hi.pixel(x * 2 + 1, y * 2);
                let s01 = hi.pixel(x * 2, y * 2 + 1);
                let s11 = hi.pixel(x * 2 + 1, y * 2 + 1);
                let is_mixed = (i32::from(s00[0]) - i32::from(s11[0])).abs() > 40
                    || (i32::from(s10[0]) - i32::from(s01[0])).abs() > 40;
                if is_mixed {
                    mixed_count += 1;
                    let exp = [
                        (u16::from(s00[0])
                            + u16::from(s10[0])
                            + u16::from(s01[0])
                            + u16::from(s11[0])
                            + 2)
                            / 4,
                        (u16::from(s00[1])
                            + u16::from(s10[1])
                            + u16::from(s01[1])
                            + u16::from(s11[1])
                            + 2)
                            / 4,
                        (u16::from(s00[2])
                            + u16::from(s10[2])
                            + u16::from(s01[2])
                            + u16::from(s11[2])
                            + 2)
                            / 4,
                    ];
                    let got = img.pixel(x, y);
                    for ch in 0..3 {
                        assert!(
                            (i32::from(got[ch]) - i32::from(exp[ch])).abs() <= 2,
                            "{label}: mixed pixel ({x},{y}) ch{ch} got={} expected={} (4sub=[{},{},{},{}])",
                            got[ch],
                            exp[ch],
                            s00[ch],
                            s10[ch],
                            s01[ch],
                            s11[ch]
                        );
                    }
                }
            }
        }
        assert!(
            mixed_count >= 16,
            "{label}: expected >= 16 mixed diagonal boundary pixels, got {mixed_count}"
        );
        img
    };

    let dark_base = MeshMaterial3D {
        base_color: ColorRgba::new(0.15, 0.15, 0.15, 1.0),
        metallic: 0.0,
        roughness: 0.5,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Opaque,
        emissive_factor: [0.0, 0.0, 0.0],
    };
    let emissive_red = MeshMaterial3D {
        emissive: ColorRgb::new(1.0, 0.0, 0.0),
        ..dark_base
    };
    let emissive_factor_red = MeshMaterial3D {
        emissive: ColorRgb::BLACK,
        emissive_factor: [1.0, 0.0, 0.0],
        ..dark_base
    };

    for (mat_tl, mat_br, label) in [
        (emissive_red, dark_base, "emissive_tl"),
        (dark_base, emissive_red, "emissive_br"),
        (emissive_factor_red, dark_base, "emissive_factor_tl"),
        (dark_base, emissive_factor_red, "emissive_factor_br"),
    ] {
        let img = assert_matches_4_subpixel_ref(mat_tl, mat_br, Vec::new(), label);
        let px_tl = img.pixel(16, 16);
        let px_br = img.pixel(48, 48);
        assert!(
            (i32::from(px_tl[0]) - i32::from(px_br[0])).abs() > 100,
            "{label}: interior colors did not contrast: tl={px_tl:?} br={px_br:?}"
        );
    }

    // Bonus check from pre-review note: t0 untextured + t1 textured (same base_color/metallic/roughness/emissive).
    let green_tex = MeshTexture3D {
        width: 2,
        height: 2,
        pixels: [0, 255, 0, 255].repeat(4),
    };
    let tex_mat = MeshMaterial3D {
        base_color: ColorRgba::new(0.8, 0.8, 0.8, 1.0),
        metallic: 0.0,
        roughness: 0.5,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: Some(0),
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Opaque,
        emissive_factor: [0.0, 0.0, 0.0],
    };
    let flat_mat = MeshMaterial3D {
        base_color_texture: None,
        ..tex_mat
    };
    let tex_img =
        assert_matches_4_subpixel_ref(flat_mat, tex_mat, vec![green_tex], "t0_flat_t1_tex");
    let flat_px = tex_img.pixel(16, 16);
    let tex_px = tex_img.pixel(48, 48);
    assert!(
        (i32::from(flat_px[0]) - i32::from(tex_px[0])).abs() > 40,
        "textured contrast too small: flat={flat_px:?} tex={tex_px:?}"
    );
}

#[test]
fn s5_mesh_rejects_non_finite_uv_and_collinear_camera_up_stays_orthonormal() {
    // 1. Non-finite UV validation across mesh, scene, render_scene_frame, and render_single_mesh_into.
    for (bad_uv, label) in [
        (Vec2::new(f32::NAN, 0.0), "nan_u"),
        (Vec2::new(0.0, f32::INFINITY), "inf_v"),
        (Vec2::new(f32::NEG_INFINITY, 0.5), "neg_inf_u"),
    ] {
        let mut mesh = build_front_quad_mesh(true, "bad_uv");
        mesh.vertices[0].uv = bad_uv;
        assert!(
            matches!(mesh.validate(), Err(Scene3DError::InvalidConfig(_))),
            "{label}: mesh.validate() must reject non-finite UV"
        );

        let mut scene = Scene3D::new();
        scene.add_object(SceneObject3D::new("bad", "Bad", mesh.clone()));
        assert!(
            matches!(scene.validate(), Err(Scene3DError::InvalidConfig(_))),
            "{label}: scene.validate() must reject non-finite UV"
        );

        let settings = RenderSettings {
            width: 32,
            height: 32,
            ..RenderSettings::default()
        };
        assert!(
            matches!(
                render_scene_frame(&scene, 0.0, &settings),
                Err(Scene3DError::InvalidConfig(_))
            ),
            "{label}: render_scene_frame must reject non-finite UV"
        );

        let mut out = vec![0_u8; 32 * 32 * 4];
        let mut scratch = RasterScratch::default();
        let params = SingleMeshRenderParams {
            mesh: &mesh,
            transform: Transform3D::default(),
            material: Material3D::default(),
            use_mesh_materials: true,
            camera: &Camera3D::default(),
            lighting: &LightingRig::default(),
            dof: DepthOfFieldConfig::default(),
            settings,
            mesh_already_validated: false,
            allow_internal_parallel: false,
        };
        assert!(
            matches!(
                render_single_mesh_into(&params, &mut scratch, &mut out),
                Err(Scene3DError::InvalidConfig(_))
            ),
            "{label}: render_single_mesh_into must reject non-finite UV"
        );
    }

    // Positive check: tiled UVs outside [0, 1] are valid.
    let mut tiled = build_front_quad_mesh(true, "tiled");
    tiled.vertices[0].uv = Vec2::new(-2.5, 3.75);
    assert!(tiled.validate().is_ok());

    // 2. Collinear, near-collinear, and zero camera `up` vectors produce valid orthonormal right-handed views.
    let settings = RenderSettings {
        width: 80,
        height: 80,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };
    let cases = [
        (
            Vec3::new(5.0, 0.0, 0.0),
            Vec3::new(1.0, 0.0, 0.0),
            "x_pos_up_x",
        ),
        (
            Vec3::new(5.0, 0.0, 0.0),
            Vec3::new(-1.0, 0.0, 0.0),
            "x_pos_up_neg_x",
        ),
        (
            Vec3::new(5.0, 0.0, 0.0),
            Vec3::new(1.0, 1e-9, 0.0),
            "x_pos_near_collinear",
        ),
        (
            Vec3::new(4.0, 5.0, 9.0),
            Vec3::new(0.4, 0.5, 0.9),
            "diag_collinear_459",
        ),
        (
            Vec3::new(3.0, 5.0, 7.0),
            Vec3::new(0.3, 0.5, 0.7),
            "diag_collinear_357",
        ),
        (Vec3::new(5.0, 0.0, 0.0), Vec3::ZERO, "x_pos_zero_up"),
        (Vec3::new(0.0, 5.0, 0.0), Vec3::UNIT_Y, "y_pos_up_y"),
        (Vec3::new(0.0, 0.0, 5.0), Vec3::UNIT_Z, "z_pos_up_z"),
    ];
    for (pos, up, label) in cases {
        let mut scene = Scene3D::new();
        scene.camera = Camera3D {
            position: pos,
            target: Vec3::ZERO,
            up,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        };
        assert_matrix_orthonormal_right_handed(&scene.camera.view_matrix(), label);
        scene.add_object(SceneObject3D::new("cube", "Cube", create_cube_mesh(1.5)));
        let img = render_scene_frame(&scene, 0.0, &settings).expect("render succeeds");
        let mut min_x = 80_u32;
        let mut max_x = 0_u32;
        let mut min_y = 80_u32;
        let mut max_y = 0_u32;
        for y in 0..80_u32 {
            for x in 0..80_u32 {
                if img.pixel(x, y)[3] > 0 {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        let bbox_w = max_x.saturating_sub(min_x) + 1;
        let bbox_h = max_y.saturating_sub(min_y) + 1;
        assert!(
            bbox_w >= 16 && bbox_h >= 16,
            "{label}: cube collapsed to {bbox_w}x{bbox_h} (< 20% of 80x80)"
        );
    }

    // Regression: standard non-collinear view matrix remains orthonormal right-handed.
    let normal_cam = Camera3D::default();
    assert_matrix_orthonormal_right_handed(&normal_cam.view_matrix(), "default_cam");
}
