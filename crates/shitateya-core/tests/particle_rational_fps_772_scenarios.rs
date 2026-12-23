//! 利用者シナリオ: 端数付きフレームレート長尺作品でのパーティクル同期（Issue #772）。
//!
//! 正本: `docs/system/scenarios/particle-rational-fps-772.md`

use std::fs;
use std::path::{Path, PathBuf};

use image::{Rgb, RgbImage, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    evaluate_particle_layer_at_frame_rational, particles_active_frame_span_rational,
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, ParticleDensityOverride,
    ParticleKind, ParticleLayer, ParticleLayerDepth, RationalFps, TimelineClip, TimelineRenderPlan,
    VideoExportSpec,
};

const WIDTH: u32 = 320;
const HEIGHT: u32 = 180;
const BG_HEX: &str = "#10141e";
const CLIP_BG_RGB: [u8; 3] = [0x1e, 0x3a, 0x5f];
const TEN_MIN_MS: u32 = 600_000;
const ONE_HOUR_MS: u32 = 3_600_000;
const DUR_MS: u32 = 1_000;

fn write_solid_png(dir: &Path, name: &str, rgb: [u8; 3]) -> PathBuf {
    let path = dir.join(name);
    RgbImage::from_pixel(WIDTH, HEIGHT, Rgb(rgb))
        .save(&path)
        .expect("save solid png");
    path
}

fn make_confetti(
    id: &str,
    start_ms: u32,
    duration_ms: u32,
    overrides: Vec<ParticleDensityOverride>,
) -> ParticleLayer {
    ParticleLayer {
        id: id.to_string(),
        name: "金紙吹雪".to_string(),
        enabled: true,
        kind: ParticleKind::Confetti,
        depth: ParticleLayerDepth::Front,
        start_ms,
        duration_ms,
        seed: 42,
        density: 260,
        angle_deg: 8.0,
        wind_speed: 0.25,
        size_px: 8.0,
        speed: 0.85,
        opacity: 1.0,
        color_hex: "#facc15".to_string(),
        density_overrides: overrides,
    }
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode preview png")
        .to_rgba8()
}

fn count_gold_pixels(img: &RgbaImage) -> usize {
    img.pixels()
        .filter(|px| {
            let [r, g, b, _] = px.0;
            r > 180 && g > 140 && b < 110
        })
        .count()
}

fn psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum_sq = 0.0_f64;
    let total = (a.width() * a.height() * 3) as f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa.0[c]) - f64::from(pb.0[c]);
            sum_sq += d * d;
        }
    }
    if sum_sq == 0.0 {
        return 99.90;
    }
    let mse = sum_sq / total;
    (10.0 * (255.0_f64 * 255.0_f64 / mse).log10()).min(99.90)
}

fn setup_fractional_project(
    bg_path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> (ShitateyaApp, String, RationalFps) {
    let app = ShitateyaApp::new();
    let rate = RationalFps::FPS_23_976;
    let snap = app
        .create_project(
            "端数fps長尺パーティクル同期".to_string(),
            CanvasSpec {
                width: WIDTH,
                height: HEIGHT,
                fps: 24,
                background_hex: BG_HEX.to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id.clone();

    let mut tl = app.get_timeline(&pid).expect("get timeline");
    tl.fps = 24;
    tl.fps_num = Some(rate.num);
    tl.fps_den = Some(rate.den);
    app.timeline_flows()
        .restore_timeline(tl)
        .expect("set 23.976fps");

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg_clip".to_string(),
            name: "背景カット".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms,
            duration_ms,
            source_in_ms: 0,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: 0.0,
            audio_gain_db: 0.0,
            muted: true,
            fade_in_ms: 0,
            fade_out_ms: 0,
            fit_mode: None,
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add background clip");

    app.upsert_particle_layer(
        &pid,
        make_confetti("pt_sync", start_ms, duration_ms, vec![]),
        "gui",
    )
    .expect("upsert particle layer");

    (app, pid, rate)
}

#[test]
fn scenario_particle_rational_fps_10min_1hour_density_and_mp4_parity() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_particle_772_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create work dir");
    let bg_png = write_solid_png(&work_dir, "clip_bg.png", CLIP_BG_RGB);
    let dump_dir = std::env::var("DUMP_PARTICLE_772_DIR")
        .ok()
        .map(PathBuf::from);
    if let Some(ref dir) = dump_dir {
        fs::create_dir_all(dir).expect("create dump dir");
    }

    // 1. 10分地点（600,000ms〜601,000ms, 23.976fps）
    let (app, pid, rate) = setup_fractional_project(&bg_png, TEN_MIN_MS, DUR_MS);
    let tl = app.get_timeline(&pid).expect("get timeline");
    let layer = &tl.particle_layers[0];
    let cs = rate.time_ms_to_frame(TEN_MIN_MS);
    let ce = cs + rate.duration_ms_to_frame_count(DUR_MS);
    assert_eq!((cs, ce), (14_386, 14_410));
    assert_eq!(layer.start_frame_index_rational(rate), cs);
    assert_eq!(layer.end_frame_index_rational(rate), ce);

    let f_before = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, cs - 1, None)
            .expect("before")
            .bytes,
    );
    let f_start = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, cs, None)
            .expect("start")
            .bytes,
    );
    let f_mid = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, cs + 12, None)
            .expect("mid")
            .bytes,
    );
    let f_done = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, ce - 1, None)
            .expect("done")
            .bytes,
    );
    let f_after = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, ce, None)
            .expect("after")
            .bytes,
    );

    if let Some(ref dir) = dump_dir {
        f_before.save(dir.join("before_14385.png")).unwrap();
        f_start.save(dir.join("start_14386.png")).unwrap();
        f_mid.save(dir.join("mid_14398.png")).unwrap();
        f_done.save(dir.join("done_14409.png")).unwrap();
        f_after.save(dir.join("after_14410.png")).unwrap();
    }

    println!(
        "AFTER_10MIN: before_14385={} start_14386={} mid_14398={} done_14409={} after_14410={}",
        count_gold_pixels(&f_before),
        count_gold_pixels(&f_start),
        count_gold_pixels(&f_mid),
        count_gold_pixels(&f_done),
        count_gold_pixels(&f_after),
    );
    assert_eq!(
        count_gold_pixels(&f_before),
        0,
        "開始前コマに粒が出ないこと"
    );
    assert!(
        count_gold_pixels(&f_start) > 100,
        "開始コマ(14386)で出現すること"
    );
    assert!(
        count_gold_pixels(&f_mid) > 100,
        "中間コマ(14398)で描画されること"
    );
    assert!(
        count_gold_pixels(&f_done) > 100,
        "末尾コマ(14409)で描画されること"
    );
    assert_eq!(
        count_gold_pixels(&f_after),
        0,
        "終了直後コマ(14410)に粒が残らないこと"
    );

    // 2. 書き出し計画の有効区間・filter_complex・短尺実 MP4 一致確認
    let export_spec = VideoExportSpec {
        output_path: work_dir.join("out.mp4").to_string_lossy().into_owned(),
        width: WIDTH,
        height: HEIGHT,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = TimelineRenderPlan::from_sequence(&tl, &export_spec).expect("render plan");
    assert_eq!(
        particles_active_frame_span_rational(
            &plan.particle_layers,
            ParticleLayerDepth::Front,
            plan.rational_fps(),
        ),
        Some((cs, ce))
    );
    let fc = plan.build_video_filter_complex_with_overlays(&[], &[], None, None, Some(1), None);
    let expected_start_sec = (cs as f64) / rate.as_f64();
    let expected_pts = format!("setpts=PTS+{expected_start_sec:.6}/TB[particles_front_ov]");
    assert!(
        fc.contains(&expected_pts),
        "expected {expected_pts} in filter_complex:\n{fc}"
    );
    println!(
        "AFTER_FC_PTS={}",
        fc.split(';')
            .find(|s| s.contains("particles_front_ov"))
            .unwrap_or("none")
    );

    // 短尺 23.976fps 実 FFmpeg MP4 書き出しと確認プレビュー PNG の一致
    let (mp4_app, mp4_pid, mp4_rate) = setup_fractional_project(&bg_png, 0, DUR_MS);
    let mp4_path = work_dir.join("particle_23976.mp4");
    let outcome = mp4_app
        .export_video(
            &mp4_pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().into_owned(),
                width: WIDTH,
                height: HEIGHT,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("export 23.976fps particle mp4");
    assert!(outcome.executed_ffmpeg);
    let extracted_png = work_dir.join("mp4_mid.png");
    let st = std::process::Command::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-i",
            &mp4_path.to_string_lossy(),
            "-vf",
            "select=eq(n\\,12)",
            "-vsync",
            "0",
            "-frames:v",
            "1",
            &extracted_png.to_string_lossy(),
        ])
        .status()
        .expect("extract mp4 frame");
    assert!(st.success());
    let mp4_mid = image::open(&extracted_png)
        .expect("open mp4 frame")
        .to_rgba8();
    let preview_mid = decode_png_rgba(
        &mp4_app
            .render_timeline_frame_at_index(&mp4_pid, 12, None)
            .expect("preview mid")
            .bytes,
    );
    let parity_psnr = psnr_db(&preview_mid, &mp4_mid);
    println!(
        "PARITY_23976_MP4_MID: preview_px={} mp4_px={} psnr={:.2}dB rate={}",
        count_gold_pixels(&preview_mid),
        count_gold_pixels(&mp4_mid),
        parity_psnr,
        mp4_rate.ffmpeg_rate_string()
    );
    assert!(
        parity_psnr >= 30.0,
        "23.976fps MP4 とプレビュー PNG の PSNR が十分高いこと: {parity_psnr:.2}dB"
    );

    // 3. 1時間地点（3,600,000ms〜3,601,000ms）＋密度変化オーバーライド＋29.97/59.94/整数回帰
    let l_1h = make_confetti(
        "pt_1h",
        ONE_HOUR_MS,
        DUR_MS,
        vec![
            ParticleDensityOverride {
                id: "ov_low".to_string(),
                start_ms: ONE_HOUR_MS,
                end_ms: ONE_HOUR_MS + 500,
                density: 60,
            },
            ParticleDensityOverride {
                id: "ov_high".to_string(),
                start_ms: ONE_HOUR_MS + 500,
                end_ms: ONE_HOUR_MS + DUR_MS,
                density: 240,
            },
        ],
    );
    assert_eq!(l_1h.start_frame_index_rational(rate), 86_314);
    assert_eq!(l_1h.end_frame_index_rational(rate), 86_338);
    let early_particles =
        evaluate_particle_layer_at_frame_rational(&l_1h, 86_316, rate, WIDTH, HEIGHT, 1.0);
    let late_particles =
        evaluate_particle_layer_at_frame_rational(&l_1h, 86_330, rate, WIDTH, HEIGHT, 1.0);
    assert_eq!(
        early_particles.len(),
        60,
        "1時間地点前半は低密度60粒であること"
    );
    assert_eq!(
        late_particles.len(),
        240,
        "1時間地点後半は高密度240粒であること"
    );

    // 落下経過速度が 23.976fps で厳密（24fps との 0.1% 差を反映）
    let p_23976 =
        evaluate_particle_layer_at_frame_rational(&l_1h, 86_324, rate, WIDTH, HEIGHT, 1.0);
    let p_24int = evaluate_particle_layer_at_frame_rational(
        &l_1h,
        86_410,
        RationalFps::from_integer(24),
        WIDTH,
        HEIGHT,
        1.0,
    );
    assert!(
        (p_23976[0].y_px - p_24int[0].y_px).abs() > 1e-3,
        "同じ相対10コマ目でも 23.976fps と 24fps で実時間経過差が反映されること"
    );

    // 29.97fps / 59.94fps 10分地点整合
    for r in [RationalFps::FPS_29_97, RationalFps::FPS_59_94] {
        let s = layer.start_frame_index_rational(r);
        assert_eq!(s, r.time_ms_to_frame(TEN_MIN_MS));
        assert_eq!(
            layer.end_frame_index_rational(r),
            s + r.duration_ms_to_frame_count(DUR_MS)
        );
    }
    // 整数 24fps / 30fps 回帰
    for int_fps in [24_u32, 30_u32] {
        let ir = RationalFps::from_integer(int_fps);
        assert_eq!(
            layer.start_frame_index_rational(ir),
            layer.start_frame_index(int_fps)
        );
        assert_eq!(
            layer.end_frame_index_rational(ir),
            layer.end_frame_index(int_fps)
        );
    }

    let _ = fs::remove_dir_all(&work_dir);
}
