//! 利用者シナリオ: デスクトップ IPC 経由で Fairlight 音響 DSP（Issue #88）と
//! Fusion 3D 空間エンジン（Issue #89）を実音声・実 3D アセットに対して実行する。
//!
//! Tauri コマンドの実関数（`audio_dsp::*` / `scene3d::*`）を直接呼び出し、
//! 6 種プリセット一覧、対数 EQ 応答曲線、非破壊 FFmpeg 音声加工＋実測 FFT スペクトラム、
//! `.obj` メッシュ検査、透過 RGBA8 3D フレーム PNG 書き出し、実 FFmpeg 3D MP4 動画書き出しまで
//! 一貫して検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::features::audio_dsp::domain::{AudioDspChain, EqBand, ParametricEq6Band};
use shitateya_core::features::scene3d::domain::{
    create_cube_mesh, Camera3D, ColorRgb, ColorRgba, EasingKind, Material3D, Scene3D,
    SceneObject3D, Transform3D, TransformKeyframe, Vec3,
};
use shitateya_lib::commands::audio_dsp::{
    evaluate_audio_dsp_curve, list_audio_dsp_presets, measure_audio_dsp_spectrum,
    process_audio_dsp_file, EvaluateAudioDspCurveInput, MeasureAudioDspSpectrumInput,
    ProcessAudioDspFileInput,
};
use shitateya_lib::commands::scene3d::{
    export_scene3d_animation_video, inspect_scene3d_mesh_file, render_scene3d_frame_png,
    ExportScene3DAnimationVideoInput, InspectScene3DMeshFileInput, RenderScene3DFramePngInput,
    Scene3DVideoFormatDto,
};
use shitateya_lib::contracts::AppError;

static SCRATCH_SEQ: AtomicU64 = AtomicU64::new(1);

fn scratch_dir(label: &str) -> PathBuf {
    let seq = SCRATCH_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "shitateya_audio_3d_ipc_{label}_{}_{seq}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("create scratch dir");
    dir
}

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn ffprobe_available() -> bool {
    Command::new("ffprobe")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn run_ffmpeg(args: &[&str]) {
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// 100Hz（低域）＋ 1000Hz（中域）の合成ステレオ WAV 素材を生成する。
fn make_dual_tone_wav(dir: &Path, name: &str) -> String {
    let path = dir.join(name);
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "aevalsrc=0.45*sin(2*PI*100*t)+0.35*sin(2*PI*1000*t)|0.45*sin(2*PI*100*t)+0.35*sin(2*PI*1000*t):s=48000:d=1.5",
        "-c:a",
        "pcm_s16le",
        "-ar",
        "48000",
        "-ac",
        "2",
        path.to_str().unwrap(),
    ]);
    path.to_string_lossy().to_string()
}

fn write_unit_cube_obj(dir: &Path, name: &str) -> String {
    let obj = r#"# Unit cube [-1, 1]^3
v -1.0 -1.0  1.0
v  1.0 -1.0  1.0
v  1.0  1.0  1.0
v -1.0  1.0  1.0
v -1.0 -1.0 -1.0
v  1.0 -1.0 -1.0
v  1.0  1.0 -1.0
v -1.0  1.0 -1.0
f 1 2 3 4
f 6 5 8 7
f 5 1 4 8
f 2 6 7 3
f 4 3 7 8
f 5 6 2 1
"#;
    let path = dir.join(name);
    fs::write(&path, obj).expect("write .obj file");
    path.to_string_lossy().to_string()
}

fn build_animated_cube_scene() -> Scene3D {
    let mut scene = Scene3D::new();
    scene.duration_sec = 2.0;
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.4, 4.2),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };

    let mut cube = SceneObject3D::new("hero_cube", "Hero Cube", create_cube_mesh(1.6));
    cube.material = Material3D {
        base_color: ColorRgba::new(0.25, 0.65, 0.95, 1.0),
        metallic: 0.2,
        roughness: 0.35,
        emissive: ColorRgb::new(0.04, 0.08, 0.12),
        double_sided: true,
    };
    cube.keyframes = vec![
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                position: Vec3::new(-0.4, 0.0, 0.0),
                rotation_deg: Vec3::new(12.0, 0.0, 0.0),
                scale: Vec3::ONE,
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 1.0,
            transform: Transform3D {
                position: Vec3::new(0.4, 0.15, 0.0),
                rotation_deg: Vec3::new(28.0, 75.0, 10.0),
                scale: Vec3::ONE,
            },
            easing: EasingKind::EaseInOut,
        },
    ];
    scene.add_object(cube);
    scene
}

#[test]
fn audio_dsp_ipc_presets_curve_processing_and_spectrum_scenario() {
    // 1. 6 種の内蔵スタジオプリセット一覧を IPC コマンド経由で取得できる
    let presets = list_audio_dsp_presets().expect("list_audio_dsp_presets succeeds");
    assert_eq!(presets.len(), 6, "all 6 studio presets must be exposed");
    let slugs: Vec<&str> = presets.iter().map(|p| p.slug.as_str()).collect();
    assert_eq!(
        slugs,
        vec![
            "voice-clarity",
            "podcast",
            "cinema-warmth",
            "club-bass",
            "concert-hall",
            "lo-fi-radio",
        ]
    );

    // 2. プリセットの DSP チェーン JSON から対数周波数応答曲線を計算できる
    let club_bass = presets
        .iter()
        .find(|p| p.slug == "club-bass")
        .expect("club-bass preset exists");
    let curve = evaluate_audio_dsp_curve(EvaluateAudioDspCurveInput {
        chain_json: club_bass.chain_json.clone(),
        num_points: Some(64),
    })
    .expect("evaluate_audio_dsp_curve succeeds");
    assert_eq!(curve.points.len(), 64);
    assert!(curve.active_stage_count >= 2);
    assert!(curve.filter_chain.as_deref().is_some_and(|s| !s.is_empty()));
    let low_band_point = curve
        .points
        .iter()
        .min_by(|a, b| {
            (a.frequency_hz - 85.0)
                .abs()
                .total_cmp(&(b.frequency_hz - 85.0).abs())
        })
        .expect("85Hz sample exists");
    assert!(
        low_band_point.magnitude_db > 3.0,
        "club-bass should boost low end around 85Hz, got {:.2} dB",
        low_band_point.magnitude_db
    );

    // 不正な JSON・範囲外ポイント数は明示的な InvalidInput として拒否される
    assert!(matches!(
        evaluate_audio_dsp_curve(EvaluateAudioDspCurveInput {
            chain_json: "{invalid json".to_string(),
            num_points: Some(64),
        }),
        Err(AppError::InvalidInput(_))
    ));
    assert!(matches!(
        evaluate_audio_dsp_curve(EvaluateAudioDspCurveInput {
            chain_json: club_bass.chain_json.clone(),
            num_points: Some(1),
        }),
        Err(AppError::InvalidInput(_))
    ));

    if !ffmpeg_available() {
        eprintln!(
            "SKIPPED (not verified): ffmpeg is not installed, skipping real audio DSP file processing"
        );
        return;
    }

    let dir = scratch_dir("audio_dsp");
    let input_wav = make_dual_tone_wav(&dir, "input_dual_tone.wav");
    let filtered_wav = dir.join("filtered_hpf.wav").to_string_lossy().to_string();
    let preset_wav = dir
        .join("preset_voice_clarity.wav")
        .to_string_lossy()
        .to_string();

    tauri::async_runtime::block_on(async {
        // 3. 入力音声の実測 FFT スペクトラム＆RMS/Peak dB を取得する
        let before = measure_audio_dsp_spectrum(MeasureAudioDspSpectrumInput {
            input_path: input_wav.clone(),
            start_sec: None,
            end_sec: None,
            preview_chain_json: Some(club_bass.chain_json.clone()),
        })
        .await
        .expect("measure_audio_dsp_spectrum before processing");
        assert!(before.duration_sec > 1.0);
        assert_eq!(before.channels, 2);
        assert_eq!(before.spectrum_bands.len(), 8);
        assert!(
            before.rms_db > -30.0 && before.peak_db > -20.0,
            "expected audible signal, got rms_db={:.2}, peak_db={:.2}",
            before.rms_db,
            before.peak_db
        );
        assert!(before.left_rms_db.is_some() && before.right_rms_db.is_some());
        assert_eq!(
            before.eq_response_curve.as_ref().map(Vec::len),
            Some(64),
            "preview EQ overlay curve returned at file sample rate"
        );
        let bass_before = before
            .spectrum_bands
            .iter()
            .find(|b| b.label == "Bass")
            .expect("Bass band exists")
            .energy_db;

        // 同一パス上書きは非破壊保護のため拒否される
        let same_path_err = process_audio_dsp_file(ProcessAudioDspFileInput {
            input_path: input_wav.clone(),
            output_path: input_wav.clone(),
            chain_json: Some(club_bass.chain_json.clone()),
            preset_slug: None,
        })
        .await;
        assert!(matches!(same_path_err, Err(AppError::InvalidInput(_))));

        // 4. 低域を強くカットする 6 バンド EQ チェーンを実音声へ非破壊適用する
        let hpf_chain = AudioDspChain {
            eq: ParametricEq6Band {
                enabled: true,
                bands: [
                    EqBand::high_pass(550.0, 0.707, true),
                    EqBand::low_shelf(220.0, -18.0, 0.707, true),
                    EqBand::peak(400.0, 0.0, 1.0, false),
                    EqBand::peak(1_000.0, 0.0, 1.0, false),
                    EqBand::peak(4_500.0, 0.0, 1.0, false),
                    EqBand::high_shelf(10_000.0, 0.0, 0.707, false),
                ],
            },
            ..Default::default()
        };
        let hpf_chain_json = serde_json::to_string(&hpf_chain).expect("serialize hpf chain");

        let processed = process_audio_dsp_file(ProcessAudioDspFileInput {
            input_path: input_wav.clone(),
            output_path: filtered_wav.clone(),
            chain_json: Some(hpf_chain_json),
            preset_slug: None,
        })
        .await
        .expect("process_audio_dsp_file succeeds");
        assert!(Path::new(&filtered_wav).is_file());
        assert_eq!(processed.active_stage_count, 1);

        // 5. 加工後ファイルの実測 FFT スペクトラムで低域（100Hz / Bass）が確実に減衰していることを検証
        let after = measure_audio_dsp_spectrum(MeasureAudioDspSpectrumInput {
            input_path: filtered_wav.clone(),
            start_sec: Some(0.1),
            end_sec: Some(1.4),
            preview_chain_json: None,
        })
        .await
        .expect("measure_audio_dsp_spectrum after processing");
        let bass_after = after
            .spectrum_bands
            .iter()
            .find(|b| b.label == "Bass")
            .expect("Bass band exists")
            .energy_db;
        assert!(
            bass_after < bass_before - 12.0,
            "HPF + LowShelf cut must attenuate 100Hz Bass energy (before={bass_before:.2} dB, after={bass_after:.2} dB)"
        );

        // 6. preset_slug 指定のみでスタジオプリセットを非破壊適用できる
        let preset_res = process_audio_dsp_file(ProcessAudioDspFileInput {
            input_path: input_wav.clone(),
            output_path: preset_wav.clone(),
            chain_json: None,
            preset_slug: Some("voice-clarity".to_string()),
        })
        .await
        .expect("process_audio_dsp_file by preset_slug succeeds");
        assert!(Path::new(&preset_wav).is_file());
        assert!(preset_res.active_stage_count >= 3);
        assert!(preset_res.metrics.duration_sec > 1.0);
    });

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn scene3d_ipc_mesh_inspect_png_render_and_mp4_export_scenario() {
    let dir = scratch_dir("scene3d");
    let obj_path = write_unit_cube_obj(&dir, "unit_cube.obj");
    let frame_t0_path = dir.join("frame_t0.png").to_string_lossy().to_string();
    let frame_t1_path = dir.join("frame_t1.png").to_string_lossy().to_string();
    let video_mp4_path = dir.join("orbit_cube.mp4").to_string_lossy().to_string();

    let scene = build_animated_cube_scene();
    let scene_json = serde_json::to_string(&scene).expect("serialize Scene3D");

    tauri::async_runtime::block_on(async {
        // 1. .obj メッシュファイルを検査し、頂点数・三角形数・バウンディングボックスを取得する
        let mesh_info = inspect_scene3d_mesh_file(InspectScene3DMeshFileInput {
            path: obj_path.clone(),
        })
        .await
        .expect("inspect_scene3d_mesh_file succeeds");
        assert_eq!(mesh_info.name, "unit_cube");
        assert_eq!(mesh_info.vertex_count, 36);
        assert_eq!(mesh_info.triangle_count, 12);
        let bbox = mesh_info.bounding_box.expect("bounding box present");
        assert!((bbox.min.x - (-1.0)).abs() < 1e-4 && (bbox.max.x - 1.0).abs() < 1e-4);
        assert!((bbox.size.y - 2.0).abs() < 1e-4 && bbox.center.z.abs() < 1e-4);

        // 存在しないアセットは NotFound として返る
        let missing_err = inspect_scene3d_mesh_file(InspectScene3DMeshFileInput {
            path: dir.join("missing.obj").to_string_lossy().to_string(),
        })
        .await;
        assert!(matches!(missing_err, Err(AppError::NotFound(_))));

        // 2. 3D シーン JSON を t=0.0s と t=0.8s で RGBA8 透過 PNG ファイルへ書き出す
        let frame0 = render_scene3d_frame_png(RenderScene3DFramePngInput {
            scene_json: scene_json.clone(),
            time_secs: 0.0,
            output_path: frame_t0_path.clone(),
            width: Some(320),
            height: Some(180),
            supersample: Some(1),
            background_image_path: None,
        })
        .await
        .expect("render_scene3d_frame_png t=0 succeeds");
        assert_eq!(frame0.width, 320);
        assert_eq!(frame0.height, 180);
        assert!(
            frame0.opaque_pixels > 500,
            "rendered cube must cover visible pixels"
        );
        assert!(
            frame0.opaque_pixels < 320 * 180,
            "transparent background must leave alpha==0 pixels around the cube"
        );

        let frame1 = render_scene3d_frame_png(RenderScene3DFramePngInput {
            scene_json: scene_json.clone(),
            time_secs: 0.8,
            output_path: frame_t1_path.clone(),
            width: Some(320),
            height: Some(180),
            supersample: Some(1),
            background_image_path: None,
        })
        .await
        .expect("render_scene3d_frame_png t=0.8 succeeds");
        assert!(frame1.opaque_pixels > 500);

        let png0 = fs::read(&frame_t0_path).expect("read rendered PNG t=0");
        let png1 = fs::read(&frame_t1_path).expect("read rendered PNG t=0.8");
        assert!(
            png0.starts_with(b"\x89PNG\r\n\x1a\n"),
            "valid PNG signature"
        );
        assert!(
            png1.starts_with(b"\x89PNG\r\n\x1a\n"),
            "valid PNG signature"
        );
        assert_ne!(
            png0, png1,
            "animated keyframes must produce distinct frames"
        );

        // 3. 3D シーン JSON・尺・FPS から実 FFmpeg MP4 動画へ書き出す
        if !ffmpeg_available() {
            eprintln!(
                "SKIPPED (not verified): ffmpeg is not installed, skipping 3D MP4 export verification"
            );
            return;
        }

        let exported = export_scene3d_animation_video(ExportScene3DAnimationVideoInput {
            scene_json: scene_json.clone(),
            start_secs: Some(0.0),
            duration_secs: 0.5,
            fps: 10,
            output_path: video_mp4_path.clone(),
            format: Some(Scene3DVideoFormatDto::Mp4H264),
            width: Some(320),
            height: Some(180),
            supersample: Some(1),
            background_image_path: None,
        })
        .await
        .expect("export_scene3d_animation_video succeeds");
        assert_eq!(exported.frame_count, 5);
        assert_eq!(exported.fps, 10);
        assert_eq!(exported.width, 320);
        assert_eq!(exported.height, 180);
        assert_eq!(exported.format, Scene3DVideoFormatDto::Mp4H264);

        let mp4_meta = fs::metadata(&video_mp4_path).expect("exported MP4 file exists");
        assert!(mp4_meta.len() > 1_000, "exported MP4 must be non-empty");

        if ffprobe_available() {
            let probe = Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height,codec_name",
                    "-of",
                    "csv=p=0",
                    &video_mp4_path,
                ])
                .output()
                .expect("ffprobe runs");
            assert!(probe.status.success());
            let info = String::from_utf8_lossy(&probe.stdout);
            assert!(
                info.contains("h264") && info.contains("320,180"),
                "ffprobe must confirm H.264 320x180 video stream, got: {info}"
            );
        }
    });

    let _ = fs::remove_dir_all(&dir);
}
