use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use shitateya_core::features::presets::adapters::render_scene_overlays_png;
use shitateya_core::features::presets::domain::SceneOverlaySpec;
use shitateya_core::features::render::domain::{
    composite_scene, parse_hex_rgba, LinearRgba, RenderAdjustment, RenderRequest,
};
use shitateya_core::features::timeline::adapters::RealTimelineFrameRenderer;
use shitateya_core::features::timeline::application::ports::TimelineFrameRendererPort;
use shitateya_core::features::timeline::domain::particle::parse_particle_hex_rgba;
use shitateya_core::features::timeline::domain::TimelineFrameSpec;

const MULTIBYTE_INPUTS: &[&str] = &["#あ", "#ああ", "#１２", "#aあいa"];

fn make_frame_spec(bg_hex: &str) -> TimelineFrameSpec {
    TimelineFrameSpec {
        project_id: "proj_845".to_string(),
        revision: 1,
        time_ms: 0,
        frame_index: 0,
        fps: 24,
        fps_num: None,
        fps_den: None,
        width: 8,
        height: 8,
        preview_scale: 1.0,
        background_hex: bg_hex.to_string(),
        all_video_track_ids: Vec::new(),
        video_track_ids: Vec::new(),
        layers: Vec::new(),
        track_matte_sources: BTreeMap::new(),
        adjustment_clips: Vec::new(),
        trim_paths: Vec::new(),
        particle_layers: Vec::new(),
        depth_camera: None,
        subtitles: Vec::new(),
        custom_luts: BTreeMap::new(),
    }
}

fn make_render_request(bg_hex: &str) -> RenderRequest {
    RenderRequest {
        project_id: "proj_845".to_string(),
        revision: 1,
        width: 8,
        height: 8,
        background_hex: bg_hex.to_string(),
        layers: Vec::new(),
        master_adjustment: RenderAdjustment::default(),
        crop: None,
    }
}

#[test]
fn scenario_hex_color_parsers_handle_multibyte_utf8_without_panicking() {
    let mut failures = Vec::new();
    let default_render_bg = LinearRgba::from_srgb_u8(0x18, 0x19, 0x1c, 0xff);

    // 1. Photo render color_space::parse_hex_rgba & composite_scene
    for &bad in MULTIBYTE_INPUTS {
        let res = catch_unwind(|| parse_hex_rgba(bad));
        match res {
            Ok(col) => {
                println!(
                    "render::parse_hex_rgba({bad:?}) -> OK {:?}",
                    col.to_srgb_u8()
                );
                if col != default_render_bg {
                    failures.push(format!(
                        "render::parse_hex_rgba({bad:?}) unexpected {col:?}"
                    ));
                }
            }
            Err(_) => {
                println!("render::parse_hex_rgba({bad:?}) -> PANIC");
                failures.push(format!("render::parse_hex_rgba({bad:?}) panicked"));
            }
        }
    }
    let comp_res = catch_unwind(AssertUnwindSafe(|| {
        composite_scene(&make_render_request("#ああ"), &[])
    }));
    match comp_res {
        Ok(Ok(canvas)) => {
            let rgba = canvas.to_rgba8();
            println!("composite_scene('#ああ') -> OK {:?}", &rgba[0..4]);
        }
        Ok(Err(err)) => {
            failures.push(format!("composite_scene('#ああ') returned Err: {err}"));
        }
        Err(_) => {
            println!("composite_scene('#ああ') -> PANIC");
            failures.push("composite_scene('#ああ') panicked".to_string());
        }
    }
    // Valid 3/6/8-digit hex codes remain identical (whitespace + case insensitive).
    assert_eq!(
        parse_hex_rgba("  #f0A  ").to_srgb_u8(),
        [0xff, 0x00, 0xaa, 0xff]
    );
    assert_eq!(
        parse_hex_rgba("#12aB34").to_srgb_u8(),
        [0x12, 0xab, 0x34, 0xff]
    );
    assert_eq!(
        parse_hex_rgba("#12ab3480").to_srgb_u8(),
        [0x12, 0xab, 0x34, 0x80]
    );

    // 2. Particle color parser
    for &bad in MULTIBYTE_INPUTS {
        let res = catch_unwind(|| parse_particle_hex_rgba(bad));
        match res {
            Ok(val) => {
                println!("parse_particle_hex_rgba({bad:?}) -> OK {val:?}");
                if val.is_some() {
                    failures.push(format!("parse_particle_hex_rgba({bad:?}) returned {val:?}"));
                }
            }
            Err(_) => {
                println!("parse_particle_hex_rgba({bad:?}) -> PANIC");
                failures.push(format!("parse_particle_hex_rgba({bad:?}) panicked"));
            }
        }
    }
    assert_eq!(
        parse_particle_hex_rgba("#f80"),
        Some([0xff, 0x88, 0x00, 0xff])
    );
    assert_eq!(
        parse_particle_hex_rgba(" #11223344 "),
        Some([0x11, 0x22, 0x33, 0x44])
    );

    // 3. Timeline frame renderer background_hex
    let renderer = RealTimelineFrameRenderer;
    for &bad in &["#ああ", "#aあいa"] {
        let spec = make_frame_spec(bad);
        let res = catch_unwind(AssertUnwindSafe(|| renderer.render_frame(&spec)));
        match res {
            Ok(Ok(frame)) => {
                let img = image::load_from_memory(&frame.bytes)
                    .expect("valid png")
                    .to_rgba8();
                let px = img.get_pixel(0, 0).0;
                println!("frame_renderer({bad:?}) -> OK {px:?}");
                if px != [20, 21, 24, 255] {
                    failures.push(format!("frame_renderer({bad:?}) unexpected bg {px:?}"));
                }
            }
            Ok(Err(err)) => {
                failures.push(format!("frame_renderer({bad:?}) returned Err: {err}"));
            }
            Err(_) => {
                println!("frame_renderer({bad:?}) -> PANIC");
                failures.push(format!("frame_renderer({bad:?}) panicked"));
            }
        }
    }

    // 4. Scene overlay renderer (validates or falls back without panicking)
    let overlay = SceneOverlaySpec::CinemaLetterbox {
        aspect_ratio: 2.39,
        color_hex: "#ああ".to_string(),
        opacity: 1.0,
    };
    let overlay_res = catch_unwind(AssertUnwindSafe(|| {
        render_scene_overlays_png(16, 16, &[overlay])
    }));
    match overlay_res {
        Ok(Ok(bytes)) => println!(
            "render_scene_overlays_png('#ああ') -> OK {} bytes",
            bytes.len()
        ),
        Ok(Err(err)) => println!("render_scene_overlays_png('#ああ') -> Err {err}"),
        Err(_) => {
            println!("render_scene_overlays_png('#ああ') -> PANIC");
            failures.push("render_scene_overlays_png('#ああ') panicked".to_string());
        }
    }

    assert!(
        failures.is_empty(),
        "Multibyte hex color handling failed:\n{}",
        failures.join("\n")
    );
}
