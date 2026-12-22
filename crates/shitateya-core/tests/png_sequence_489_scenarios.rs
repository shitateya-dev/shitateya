//! User scenario tests for Issue #489:
//! Transparent PNG image sequence import (natural numeric sort & missing-frame detection),
//! explicit gap policies (`leave_blank`, `hold_previous`, `substitute_path`),
//! alpha & position preservation over background video/image, single-frame replacement isolation,
//! Smart Render Cache invalidation & `media_sources` coverage,
//! transparent PNG sequence export -> brand-new project round-trip parity,
//! and `.sht` save/reload parity across Preview PNG, real FFmpeg MP4, and PNG sequence export.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    collect_visual_source_paths, ClipColorAdjustment, ClipFitMode, ClipPlacementMode,
    ClipTransform, GapPolicy, ImageSequenceClipSpec, PngSequenceExportSpec, PreviewCachePlanner,
    PreviewCacheSegmentState, SourceFileFingerprint, TimelineClip, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "shitateya_{prefix}_{}_{}",
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let canonical = fs::canonicalize(&dir).unwrap_or(dir);
        Self(canonical)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: Rgba<u8>) {
    let img = RgbaImage::from_pixel(width, height, rgba);
    img.save(path).expect("save solid png");
}

/// Draws a transparent `width x height` PNG with a crisp opaque square centered at `(cx, cy)`
/// of half-size `half_r` so both alpha preservation and exact pixel position can be measured.
fn write_transparent_cel_png(
    path: &Path,
    width: u32,
    height: u32,
    cx: u32,
    cy: u32,
    half_r: u32,
    color: Rgba<u8>,
) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    let x0 = cx.saturating_sub(half_r);
    let x1 = (cx + half_r).min(width);
    let y0 = cy.saturating_sub(half_r);
    let y1 = (cy + half_r).min(height);
    for y in y0..y1 {
        for x in x0..x1 {
            img.put_pixel(x, y, color);
        }
    }
    img.save(path).expect("save transparent cel png");
}

fn decode_png_bytes(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode png bytes")
        .to_rgba8()
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("mp4 path utf-8"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-fps_mode",
            "passthrough",
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extract");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg failed to extract frame {frame_index}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_bytes(&out.stdout)
}

fn compute_psnr_rgba(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let total_channels = (a.width() as f64) * (a.height() as f64) * 4.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..4 {
            let d = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse += d * d;
        }
    }
    mse /= total_channels.max(1.0);
    if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn assert_rgb_close(actual: Rgba<u8>, expected: [u8; 3], tol: i32, context: &str) {
    for ch in 0..3 {
        let diff = (i32::from(actual[ch]) - i32::from(expected[ch])).abs();
        assert!(
            diff <= tol,
            "{context}: channel {ch} actual={} expected={} (tol={tol}) full={actual:?}",
            actual[ch],
            expected[ch]
        );
    }
}

fn make_bg_clip(id: &str, path: &Path, duration_frames: u64, fps: u32) -> TimelineClip {
    let duration_ms = (duration_frames * 1_000 / u64::from(fps)) as u32;
    TimelineClip {
        id: id.to_string(),
        name: "青背景".to_string(),
        source_path: path.to_string_lossy().to_string(),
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
        fit_mode: Some(ClipFitMode::Contain),
        start_frame: Some(0),
        duration_frames: Some(duration_frames),
        source_in_frame: Some(0),
    }
}

#[test]
fn scenario_png_sequence_natural_sort_gaps_overlay_replace_and_roundtrip() {
    const W: u32 = 160;
    const H: u32 = 120;
    const FPS: u32 = 10;

    let tmp = TempDirGuard::new("png_seq_489");
    let seq_dir = tmp.path().join("cels");
    fs::create_dir_all(&seq_dir).expect("create cels dir");

    // 1. Create unpadded numbered transparent PNGs: 1, 2, [missing 3], 4, [missing 5], 6..=10
    // Foreground square is centered at (80, 60) with half-size 16 (32x32 square).
    // Background around it is 100% transparent (alpha == 0).
    let frame_colors: &[(u64, [u8; 3])] = &[
        (1, [230, 30, 30]),   // Red
        (2, [30, 220, 40]),   // Green
        (4, [235, 215, 25]),  // Yellow
        (6, [220, 90, 20]),   // Orange-ish
        (7, [160, 40, 220]),  // Purple
        (8, [30, 200, 210]),  // Teal
        (9, [230, 120, 180]), // Pink
        (10, [225, 35, 200]), // Magenta
    ];

    let mut scrambled_paths = Vec::new();
    for &(num, rgb) in frame_colors {
        let path = seq_dir.join(format!("cel_{num}.png"));
        write_transparent_cel_png(&path, W, H, 80, 60, 16, Rgba([rgb[0], rgb[1], rgb[2], 255]));
        scrambled_paths.push(path.to_string_lossy().to_string());
    }
    // Intentionally sort lexicographically ("cel_1.png", "cel_10.png", "cel_2.png", ...)
    // to prove the domain parser ALWAYS restores natural numeric order.
    scrambled_paths.sort();
    assert!(
        scrambled_paths[1].ends_with("cel_10.png"),
        "precondition: input order must be lexicographic (1, 10, 2, ...)"
    );

    // Also verify zero-padded format parsing (cell_0001.png, cell_0002.png, cell_0010.png).
    let padded_spec = ImageSequenceClipSpec::from_paths(
        &[
            "/tmp/cell_0010.png".to_string(),
            "/tmp/cell_0001.png".to_string(),
            "/tmp/cell_0002.png".to_string(),
        ],
        GapPolicy::LeaveBlank,
        None,
    )
    .expect("parse zero-padded sequence");
    assert_eq!(padded_spec.pad_width, 4);
    assert_eq!(padded_spec.start_number, 1);
    assert_eq!(padded_spec.end_number, 10);
    assert_eq!(padded_spec.total_slots(), 10);
    assert_eq!(padded_spec.missing_indices, vec![3, 4, 5, 6, 7, 8, 9]);

    // Create blue background PNG (v1), cyan substitute PNG, and replaced cel_4 PNG.
    let bg_blue_rgb = [20_u8, 60_u8, 220_u8];
    let bg_path = tmp.path().join("bg_blue.png");
    write_solid_png(
        &bg_path,
        W,
        H,
        Rgba([bg_blue_rgb[0], bg_blue_rgb[1], bg_blue_rgb[2], 255]),
    );

    let sub_cyan_rgb = [25_u8, 225_u8, 235_u8];
    let sub_path = tmp.path().join("gap_substitute.png");
    write_transparent_cel_png(
        &sub_path,
        W,
        H,
        80,
        60,
        16,
        Rgba([sub_cyan_rgb[0], sub_cyan_rgb[1], sub_cyan_rgb[2], 255]),
    );

    let replaced4_rgb = [245_u8, 130_u8, 20_u8];
    let replaced4_path = tmp.path().join("cel_4_fixed.png");
    write_transparent_cel_png(
        &replaced4_path,
        W,
        H,
        80,
        60,
        16,
        Rgba([replaced4_rgb[0], replaced4_rgb[1], replaced4_rgb[2], 255]),
    );

    // 2. Build project (160x120 @ 10fps), place blue background on v1, and PNG sequence on v2
    // with an explicit offset: pan_x = +0.125 (+20px -> center x=100), pan_y = -0.1 (-12px -> center y=48).
    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "作画連番テスト".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: FPS,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_bg_clip("bg_1", &bg_path, 10, FPS),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add background clip");

    let offset_transform = ClipTransform {
        pan_x: 0.125, // +20 px on 160px width -> square center moves from 80 -> 100
        pan_y: -0.1,  // -12 px on 120px height -> square center moves from 60 -> 48
        ..ClipTransform::default()
    };
    let seq_after_import = app
        .import_image_sequence_clip_from_paths(
            &project_id,
            "v2",
            "seq_cel".to_string(),
            "作画セル連番".to_string(),
            &scrambled_paths,
            GapPolicy::LeaveBlank,
            None,
            0,
            ClipPlacementMode::Exact,
            Some(offset_transform.clone()),
            "test",
        )
        .expect("import png sequence");

    let seq_spec = seq_after_import
        .clip_image_sequence("seq_cel")
        .expect("sequence spec attached");
    assert_eq!(seq_spec.start_number, 1);
    assert_eq!(seq_spec.end_number, 10);
    assert_eq!(seq_spec.total_slots(), 10, "gaps must never be collapsed");
    assert_eq!(seq_spec.missing_indices, vec![3, 5]);
    assert_eq!(
        seq_spec.frames.keys().copied().collect::<Vec<_>>(),
        vec![1, 2, 4, 6, 7, 8, 9, 10]
    );
    let (_, seq_clip) = seq_after_import.find_clip("seq_cel").expect("seq clip");
    assert_eq!(seq_clip.duration_frames, Some(10));
    assert_eq!(seq_clip.duration_ms, 1_000);

    // Coordinates after offset:
    // - Foreground center: (100, 48)
    // - Transparent background check point: (20, 100) (well outside the shifted 32x32 square)
    let fg_pt = (100_u32, 48_u32);
    let bg_pt = (20_u32, 100_u32);

    // 3. Verify GapPolicy::LeaveBlank in BOTH Preview PNG and Real FFmpeg MP4
    let mp4_blank = tmp.path().join("export_leave_blank.mp4");
    app.export_video(
        &project_id,
        &VideoExportSpec {
            output_path: mp4_blank.to_string_lossy().to_string(),
            width: W,
            height: H,
            fps: FPS,
            mix_preset: shitateya_core::features::timeline::domain::AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("export mp4 (leave_blank)");

    for (frame_idx, expected_fg_opt) in [
        (0_u64, Some([230, 30, 30])),  // cel_1 (red)
        (1_u64, Some([30, 220, 40])),  // cel_2 (green)
        (2_u64, None),                 // missing #3 -> blank (blue background only)
        (3_u64, Some([235, 215, 25])), // cel_4 (yellow)
        (4_u64, None),                 // missing #5 -> blank (blue background only)
        (9_u64, Some([225, 35, 200])), // cel_10 (magenta)
    ] {
        let preview = decode_png_bytes(
            &app.render_timeline_frame_at_index(&project_id, frame_idx, None)
                .expect("preview frame")
                .bytes,
        );
        let mp4_frame = extract_mp4_frame_rgba(&mp4_blank, frame_idx as u32);
        let expected_at_fg = expected_fg_opt.unwrap_or(bg_blue_rgb);

        assert_rgb_close(
            *preview.get_pixel(fg_pt.0, fg_pt.1),
            expected_at_fg,
            3,
            &format!("leave_blank preview fg frame {frame_idx}"),
        );
        assert_rgb_close(
            *preview.get_pixel(bg_pt.0, bg_pt.1),
            bg_blue_rgb,
            3,
            &format!("leave_blank preview transparent bg frame {frame_idx}"),
        );
        assert_rgb_close(
            *mp4_frame.get_pixel(fg_pt.0, fg_pt.1),
            expected_at_fg,
            18,
            &format!("leave_blank mp4 fg frame {frame_idx}"),
        );
        assert_rgb_close(
            *mp4_frame.get_pixel(bg_pt.0, bg_pt.1),
            bg_blue_rgb,
            18,
            &format!("leave_blank mp4 transparent bg frame {frame_idx}"),
        );
    }

    // 4. Switch GapPolicy -> HoldPrevious and verify BOTH Preview PNG and Real FFmpeg MP4
    let seq_hold = app
        .set_clip_image_sequence_gap_policy(
            &project_id,
            "seq_cel",
            GapPolicy::HoldPrevious,
            None,
            "test",
        )
        .expect("set hold_previous");
    let hash_before_hold_check = build_first_segment_hash(&seq_after_import);
    let hash_after_hold = build_first_segment_hash(&seq_hold);
    assert_ne!(
        hash_before_hold_check, hash_after_hold,
        "Smart Render Cache hash must invalidate when gap_policy changes"
    );

    let mp4_hold = tmp.path().join("export_hold_previous.mp4");
    app.export_video(
        &project_id,
        &VideoExportSpec {
            output_path: mp4_hold.to_string_lossy().to_string(),
            width: W,
            height: H,
            fps: FPS,
            mix_preset: shitateya_core::features::timeline::domain::AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("export mp4 (hold_previous)");

    // Frame 2 (#3) must hold #2 (green); Frame 4 (#5) must hold #4 (yellow).
    for (frame_idx, expected_fg) in [
        (2_u64, [30_u8, 220, 40]),  // held from cel_2
        (4_u64, [235_u8, 215, 25]), // held from cel_4
    ] {
        let preview = decode_png_bytes(
            &app.render_timeline_frame_at_index(&project_id, frame_idx, None)
                .expect("preview hold frame")
                .bytes,
        );
        let mp4_frame = extract_mp4_frame_rgba(&mp4_hold, frame_idx as u32);
        assert_rgb_close(
            *preview.get_pixel(fg_pt.0, fg_pt.1),
            expected_fg,
            3,
            &format!("hold_previous preview frame {frame_idx}"),
        );
        assert_rgb_close(
            *mp4_frame.get_pixel(fg_pt.0, fg_pt.1),
            expected_fg,
            18,
            &format!("hold_previous mp4 frame {frame_idx}"),
        );
    }

    // 5. Switch GapPolicy -> SubstitutePath and verify Preview PNG + MP4 + media_sources + cache hash
    let seq_sub = app
        .set_clip_image_sequence_gap_policy(
            &project_id,
            "seq_cel",
            GapPolicy::SubstitutePath,
            Some(sub_path.to_string_lossy().to_string()),
            "test",
        )
        .expect("set substitute_path");
    assert_ne!(
        hash_after_hold,
        build_first_segment_hash(&seq_sub),
        "Smart Render Cache hash must invalidate when substitute_path policy is applied"
    );

    let visual_paths = collect_visual_source_paths(&seq_sub);
    assert!(
        visual_paths.contains(&sub_path.to_string_lossy().to_string()),
        "collect_visual_source_paths must include substitute_path"
    );
    for path in &scrambled_paths {
        assert!(
            visual_paths.contains(path),
            "collect_visual_source_paths must include sequence frame {path}"
        );
    }
    let media_sources: Vec<String> = seq_sub
        .media_sources()
        .into_iter()
        .map(|s| s.path)
        .collect();
    assert!(
        media_sources.contains(&sub_path.to_string_lossy().to_string()),
        "media_sources must include substitute_path"
    );
    for path in &scrambled_paths {
        assert!(
            media_sources.contains(path),
            "media_sources must include sequence frame {path}"
        );
    }

    let mp4_sub = tmp.path().join("export_substitute.mp4");
    app.export_video(
        &project_id,
        &VideoExportSpec {
            output_path: mp4_sub.to_string_lossy().to_string(),
            width: W,
            height: H,
            fps: FPS,
            mix_preset: shitateya_core::features::timeline::domain::AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("export mp4 (substitute_path)");

    for frame_idx in [2_u64, 4_u64] {
        let preview = decode_png_bytes(
            &app.render_timeline_frame_at_index(&project_id, frame_idx, None)
                .expect("preview sub frame")
                .bytes,
        );
        let mp4_frame = extract_mp4_frame_rgba(&mp4_sub, frame_idx as u32);
        assert_rgb_close(
            *preview.get_pixel(fg_pt.0, fg_pt.1),
            sub_cyan_rgb,
            3,
            &format!("substitute preview frame {frame_idx}"),
        );
        assert_rgb_close(
            *mp4_frame.get_pixel(fg_pt.0, fg_pt.1),
            sub_cyan_rgb,
            18,
            &format!("substitute mp4 frame {frame_idx}"),
        );
    }

    // 6. Replace ONLY frame #4 (cel_4.png -> cel_4_fixed.png) and prove 0 diff on #1, #2, #10!
    let before_f1 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 0, None)
            .expect("before f1")
            .bytes,
    );
    let before_f2 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 1, None)
            .expect("before f2")
            .bytes,
    );
    let before_f10 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 9, None)
            .expect("before f10")
            .bytes,
    );
    let hash_before_replace = build_first_segment_hash(&seq_sub);

    let seq_replaced = app
        .replace_clip_image_sequence_frame(
            &project_id,
            "seq_cel",
            4,
            replaced4_path.to_string_lossy().to_string(),
            "test",
        )
        .expect("replace frame 4");
    assert_ne!(
        hash_before_replace,
        build_first_segment_hash(&seq_replaced),
        "Smart Render Cache hash must invalidate when a single frame is replaced"
    );

    let after_f1 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 0, None)
            .expect("after f1")
            .bytes,
    );
    let after_f2 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 1, None)
            .expect("after f2")
            .bytes,
    );
    let after_f4 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 3, None)
            .expect("after f4")
            .bytes,
    );
    let after_f10 = decode_png_bytes(
        &app.render_timeline_frame_at_index(&project_id, 9, None)
            .expect("after f10")
            .bytes,
    );

    assert_eq!(
        before_f1.as_raw(),
        after_f1.as_raw(),
        "cel_1 must have 0 pixel/position diff after replacing cel_4"
    );
    assert_eq!(
        before_f2.as_raw(),
        after_f2.as_raw(),
        "cel_2 must have 0 pixel/position diff after replacing cel_4"
    );
    assert_eq!(
        before_f10.as_raw(),
        after_f10.as_raw(),
        "cel_10 must have 0 pixel/position diff after replacing cel_4"
    );
    assert_rgb_close(
        *after_f4.get_pixel(fg_pt.0, fg_pt.1),
        replaced4_rgb,
        3,
        "replaced cel_4 must display new orange color at exact offset position",
    );

    // 7. Save `.sht` -> reload in a separate ShitateyaApp instance and verify exact persistence!
    let sht_path = tmp.path().join("cel_project.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("sht path"))
        .expect("save .sht");

    let app_reloaded = ShitateyaApp::new();
    let reopened = app_reloaded
        .open_project_from_path(sht_path.to_str().expect("sht path"), "test")
        .expect("reopen .sht");
    let reloaded_seq = app_reloaded
        .get_timeline(&reopened.document.id)
        .expect("reloaded timeline");
    assert_eq!(
        reloaded_seq.clip_image_sequence("seq_cel"),
        seq_replaced.clip_image_sequence("seq_cel"),
        "reloaded ImageSequenceClipSpec must match saved spec"
    );
    for frame_idx in [0_u64, 1, 2, 3, 9] {
        let orig = app
            .render_timeline_frame_at_index(&project_id, frame_idx, None)
            .expect("orig render");
        let re = app_reloaded
            .render_timeline_frame_at_index(&reopened.document.id, frame_idx, None)
            .expect("reloaded render");
        assert_eq!(
            decode_png_bytes(&orig.bytes).as_raw(),
            decode_png_bytes(&re.bytes).as_raw(),
            ".sht reload preview mismatch at frame {frame_idx}"
        );
    }

    // 8. Remove/hide background track, switch to LeaveBlank, export Transparent PNG Sequence,
    // and re-import into a BRAND-NEW project to verify 100% alpha + position + order round-trip!
    app.set_track_state(
        &project_id,
        "v1",
        shitateya_core::features::timeline::application::flows::TrackStatePatch {
            muted: None,
            solo: None,
            visible: Some(false),
            volume_db: None,
        },
        "test",
    )
    .expect("hide background track");
    app.set_clip_image_sequence_gap_policy(
        &project_id,
        "seq_cel",
        GapPolicy::LeaveBlank,
        None,
        "test",
    )
    .expect("switch back to leave_blank");

    let export_dir = tmp.path().join("exported_alpha_seq");
    let export_outcome = app
        .export_timeline_png_sequence(
            &project_id,
            &PngSequenceExportSpec {
                output_dir: export_dir.to_string_lossy().to_string(),
                prefix: "take_".to_string(),
                start_number: 1,
                pad_width: 4,
                width: None,
                height: None,
                start_frame: None,
                end_frame: None,
                transparent_background: true,
                background_hex: None,
            },
        )
        .expect("export transparent png sequence");

    assert_eq!(export_outcome.frame_count, 10);
    assert_eq!(export_outcome.exported_paths.len(), 10);
    assert!(export_outcome.exported_paths[0].ends_with("take_0001.png"));
    assert!(export_outcome.exported_paths[9].ends_with("take_0010.png"));

    // Verify blank slots (#3 = index 2, #5 = index 4) are 100% alpha == 0
    for blank_idx in [2_usize, 4_usize] {
        let blank_png = image::open(&export_outcome.exported_paths[blank_idx])
            .expect("open exported blank png")
            .to_rgba8();
        assert!(
            blank_png.pixels().all(|px| px[3] == 0),
            "exported blank slot index {blank_idx} must be 100% transparent (alpha == 0)"
        );
    }

    // Re-import exported transparent PNG sequence into a BRAND-NEW project in a brand-new app!
    let new_app = ShitateyaApp::new();
    let new_proj = new_app
        .create_project(
            "再取込先プロジェクト".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: FPS,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create new project");
    let new_pid = new_proj.document.id.clone();

    let new_seq = new_app
        .import_image_sequence_clip_from_dir(
            &new_pid,
            "v1",
            "reimported_seq".to_string(),
            "書き戻し連番".to_string(),
            export_dir.to_str().expect("export dir"),
            GapPolicy::LeaveBlank,
            None,
            0,
            ClipPlacementMode::Exact,
            None,
            "test",
        )
        .expect("re-import exported png sequence into new project");

    let new_spec = new_seq
        .clip_image_sequence("reimported_seq")
        .expect("reimported spec");
    assert_eq!(new_spec.total_slots(), 10);
    assert_eq!(new_spec.start_number, 1);
    assert_eq!(new_spec.end_number, 10);
    assert!(new_spec.missing_indices.is_empty());

    // Compare EVERY frame (0..10) between:
    // (A) exported transparent PNG on disk (from original project with offset & replaced #4)
    // (B) re-imported new project rendered onto transparent canvas
    let orig_timeline = app.get_timeline(&project_id).expect("orig timeline");
    let new_timeline = new_app.get_timeline(&new_pid).expect("new timeline");
    let renderer = shitateya_core::features::timeline::adapters::RealTimelineFrameRenderer;
    use shitateya_core::features::timeline::application::ports::TimelineFrameRendererPort;

    for frame_idx in 0..10_u64 {
        let orig_spec =
            orig_timeline.build_frame_spec_at_frame(frame_idx, None, "transparent".to_string());
        let orig_rgba = decode_png_bytes(&renderer.render_frame(&orig_spec).expect("orig").bytes);

        let re_spec =
            new_timeline.build_frame_spec_at_frame(frame_idx, None, "transparent".to_string());
        let re_rgba = decode_png_bytes(&renderer.render_frame(&re_spec).expect("re").bytes);

        let disk_rgba = image::open(&export_outcome.exported_paths[frame_idx as usize])
            .expect("disk png")
            .to_rgba8();

        // Alpha == 0 mask must match 100% pixel-for-pixel across all 3!
        for y in 0..H {
            for x in 0..W {
                let oa = orig_rgba.get_pixel(x, y)[3] == 0;
                let ra = re_rgba.get_pixel(x, y)[3] == 0;
                let da = disk_rgba.get_pixel(x, y)[3] == 0;
                assert_eq!(
                    oa, ra,
                    "alpha==0 mask mismatch at frame {frame_idx} ({x},{y}): orig={oa} reimport={ra}"
                );
                assert_eq!(
                    oa, da,
                    "alpha==0 mask mismatch at frame {frame_idx} ({x},{y}): orig={oa} disk={da}"
                );
            }
        }

        let psnr = compute_psnr_rgba(&orig_rgba, &re_rgba);
        assert!(
            psnr >= 90.0,
            "round-trip PSNR at frame {frame_idx} must be >= 90dB (got {psnr:.2}dB)"
        );
    }
}

fn build_first_segment_hash(
    seq: &shitateya_core::features::timeline::domain::TimelineSequence,
) -> String {
    let mut fps_map: BTreeMap<String, SourceFileFingerprint> = BTreeMap::new();
    for path in collect_visual_source_paths(seq) {
        if let Ok(meta) = fs::metadata(&path) {
            let modified_unix_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            let content_hash = fs::read(&path)
                .map(|bytes| {
                    shitateya_core::features::timeline::domain::compute_content_fingerprint_hex(
                        &bytes,
                    )
                })
                .unwrap_or_default();
            fps_map.insert(
                path.clone(),
                SourceFileFingerprint {
                    path,
                    byte_len: meta.len(),
                    modified_unix_ms,
                    content_hash,
                },
            );
        }
    }
    let plan = PreviewCachePlanner::build_plan(
        seq,
        seq.width,
        seq.height,
        Some("#141518"),
        2_000,
        &fps_map,
        |_| PreviewCacheSegmentState::Pending,
    );
    plan.segments
        .first()
        .expect("at least one preview cache segment")
        .hash
        .clone()
}

#[test]
fn scenario_png_sequence_validation_and_gap_fill_preserves_siblings() {
    let tmp = TempDirGuard::new("png_seq_489_edge");
    let p1 = tmp.path().join("shot_1.png");
    let p3 = tmp.path().join("shot_3.png");
    let p2 = tmp.path().join("shot_2.png");
    write_transparent_cel_png(&p1, 64, 64, 32, 32, 10, Rgba([220, 40, 40, 255]));
    write_transparent_cel_png(&p3, 64, 64, 32, 32, 10, Rgba([40, 40, 220, 255]));
    write_transparent_cel_png(&p2, 64, 64, 32, 32, 10, Rgba([40, 220, 40, 255]));

    // Empty list or unnumbered filename must be rejected cleanly.
    assert!(ImageSequenceClipSpec::from_paths(&[], GapPolicy::LeaveBlank, None).is_err());
    assert!(ImageSequenceClipSpec::from_paths(
        &["/tmp/no_number.png".to_string()],
        GapPolicy::LeaveBlank,
        None,
    )
    .is_err());
    // SubstitutePath with missing frames and no substitute_path must be rejected.
    assert!(ImageSequenceClipSpec::from_paths(
        &[
            p1.to_string_lossy().to_string(),
            p3.to_string_lossy().to_string(),
        ],
        GapPolicy::SubstitutePath,
        None,
    )
    .is_err());

    let app = ShitateyaApp::new();
    let proj = app
        .create_project(
            "欠番補充テスト".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 10,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = proj.document.id;

    let seq = app
        .import_image_sequence_clip_from_paths(
            &pid,
            "v1",
            "seq_edge".to_string(),
            "3コマ連番".to_string(),
            &[
                p3.to_string_lossy().to_string(),
                p1.to_string_lossy().to_string(),
            ],
            GapPolicy::LeaveBlank,
            None,
            0,
            ClipPlacementMode::Exact,
            None,
            "test",
        )
        .expect("import with gap #2");
    assert_eq!(
        seq.clip_image_sequence("seq_edge")
            .expect("spec")
            .missing_indices,
        vec![2]
    );

    // Fill missing slot #2 directly: missing_indices becomes empty, total_slots stays 3, #1 and #3 stay intact.
    let before_f1 = app
        .render_timeline_frame_at_index(&pid, 0, None)
        .expect("before f1")
        .bytes;
    let before_f3 = app
        .render_timeline_frame_at_index(&pid, 2, None)
        .expect("before f3")
        .bytes;

    let seq_filled = app
        .replace_clip_image_sequence_frame(
            &pid,
            "seq_edge",
            2,
            p2.to_string_lossy().to_string(),
            "test",
        )
        .expect("fill slot #2");
    let filled_spec = seq_filled.clip_image_sequence("seq_edge").expect("spec");
    assert!(filled_spec.missing_indices.is_empty());
    assert_eq!(filled_spec.total_slots(), 3);

    let after_f1 = app
        .render_timeline_frame_at_index(&pid, 0, None)
        .expect("after f1")
        .bytes;
    let after_f3 = app
        .render_timeline_frame_at_index(&pid, 2, None)
        .expect("after f3")
        .bytes;
    assert_eq!(before_f1, after_f1);
    assert_eq!(before_f3, after_f3);
}
