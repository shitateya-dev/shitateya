//! Issue #416 Smart Render Cache end-to-end scenario tests:
//! 1. 44-second, 70+ clip 30fps vertical timeline including a 9-up stacked video grid,
//!    a keyframed 3D `.obj` clip, and subtitles -> 22 fixed 2.0s segments rendered in parallel
//!    with valid 30fps (`nb_frames >= 55`) playable H.264 MP4s.
//! 2. Incremental dirty invalidation: editing 1 clip at t=20s..22s invalidates ONLY 1–2
//!    overlapping segments while >= 20 segments remain instant cache hits.
//! 3. Bounded disk cache eviction & path-traversal rejection.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind, Model3dClipSpec,
    Model3dTransformKeyframeSpec, PreviewCacheSegmentState, SubtitleCue, SubtitleStyle,
    TimelineClip, TrackKind, PREVIEW_CACHE_SEGMENT_DURATION_MS,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!(
        "shitateya_smart_cache_416_{label}_{}_{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

struct TempDirGuard(PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn generate_test_video(path: &Path, duration_sec: u32, filter: &str) {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("{filter}=size=320x480:rate=30:duration={duration_sec}"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "26",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ])
        .arg(path)
        .output()
        .expect("run ffmpeg to generate test fixture");
    assert!(
        out.status.success(),
        "failed to create video fixture {}: {}",
        path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
}

fn write_test_cube_obj(path: &Path) {
    let obj = "\
v -0.6 -0.6 -0.6
v  0.6 -0.6 -0.6
v  0.6  0.6 -0.6
v -0.6  0.6 -0.6
v -0.6 -0.6  0.6
v  0.6 -0.6  0.6
v  0.6  0.6  0.6
v -0.6  0.6  0.6
f 1 2 3 4
f 5 6 7 8
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
";
    fs::write(path, obj).expect("write test cube obj");
}

fn probe_video_stream(path: &Path) -> (u32, u32, u32, String) {
    let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).expect("resolve ffprobe");
    let out = Command::new(&ffprobe.path)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-count_frames",
            "-show_entries",
            "stream=width,height,nb_read_frames,codec_name",
            "-of",
            "csv=p=0",
        ])
        .arg(path)
        .output()
        .expect("run ffprobe");
    assert!(
        out.status.success(),
        "ffprobe failed on {}: {}",
        path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let parts: Vec<&str> = line.split(',').collect();
    assert!(
        parts.len() >= 4,
        "unexpected ffprobe output for {}: {line}",
        path.display()
    );
    let codec = parts[0].trim().to_string();
    let width: u32 = parts[1].trim().parse().expect("parse width");
    let height: u32 = parts[2].trim().parse().expect("parse height");
    let frames: u32 = parts[3].trim().parse().expect("parse nb_read_frames");
    (width, height, frames, codec)
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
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

fn build_44s_70plus_clip_project(
    app: &ShitateyaApp,
    fixtures_dir: &Path,
) -> (String, String, PathBuf) {
    let vid_a = fixtures_dir.join("clip_a.mp4");
    let vid_b = fixtures_dir.join("clip_b.mp4");
    let cube_obj = fixtures_dir.join("title_cube.obj");
    generate_test_video(&vid_a, 6, "testsrc2");
    generate_test_video(&vid_b, 6, "smptebars");
    write_test_cube_obj(&cube_obj);

    let created = app
        .create_project(
            "Issue416_SmartCache_44s".to_string(),
            CanvasSpec {
                width: 1080,
                height: 1920,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create 9:16 30fps project");
    let project_id = created.document.id;

    // Add tracks v3..v9 so we can compose a genuine 9-up stacked video grid scene.
    for track_num in 3..=9 {
        app.add_timeline_track(
            &project_id,
            format!("v{track_num}"),
            format!("Grid Layer {track_num}"),
            TrackKind::Video,
            "test",
        )
        .expect("add grid video track");
    }

    // 1. Place 44 clips on v1 (1 clip every 1,000 ms across 0..44,000 ms -> 44 clips).
    // Clip #20 sits cleanly at 20,000..21,000 ms inside segment #10 (20,000..22,000 ms).
    let mut edited_clip_id = String::new();
    for sec in 0..44_u32 {
        let clip_id = format!("v1_clip_{sec:02}");
        if sec == 20 {
            edited_clip_id = clip_id.clone();
        }
        let src = if sec % 2 == 0 { &vid_a } else { &vid_b };
        let clip = make_clip(&clip_id, &format!("Cut {sec}"), src, sec * 1_000, 1_000);
        app.add_timeline_clip(&project_id, "v1", clip, ClipPlacementMode::Exact, "test")
            .expect("add v1 clip");
    }

    // 2. Place 18 overlay clips on v2 (accent cuts across the timeline -> 62 clips total).
    for idx in 0..18_u32 {
        let start_ms = idx * 2_000 + 250;
        if start_ms + 750 > 44_000
            || (12_000..18_000).contains(&start_ms)
            || (4_000..8_000).contains(&start_ms)
        {
            continue;
        }
        let mut clip = make_clip(
            &format!("v2_accent_{idx:02}"),
            &format!("Accent {idx}"),
            &vid_b,
            start_ms,
            750,
        );
        clip.transform.zoom = 0.45;
        clip.transform.pan_x = 0.22;
        clip.transform.pan_y = -0.22;
        app.add_timeline_clip(&project_id, "v2", clip, ClipPlacementMode::Exact, "test")
            .expect("add v2 accent clip");
    }

    // 3. Place a genuine 9-up stacked video grid scene across v1..v9 at 12,000..16,000 ms
    //    (8 additional simultaneous tracks on top of v1 -> +16 clips across two 2s windows!).
    for window_idx in 0..2_u32 {
        let seg_start = 12_000 + window_idx * 2_000;
        for grid_idx in 1..9_u32 {
            let track_id = format!("v{}", grid_idx + 1);
            let row = (grid_idx / 3) as f64;
            let col = (grid_idx % 3) as f64;
            let mut clip = make_clip(
                &format!("grid_{window_idx}_t{grid_idx}"),
                &format!("Grid {grid_idx}"),
                if grid_idx % 2 == 0 { &vid_a } else { &vid_b },
                seg_start,
                2_000,
            );
            clip.transform.zoom = 0.33;
            clip.transform.pan_x = (col - 1.0) * 0.33;
            clip.transform.pan_y = (row - 1.0) * 0.33;
            app.add_timeline_clip(
                &project_id,
                &track_id,
                clip,
                ClipPlacementMode::Exact,
                "test",
            )
            .expect("add 9-up grid clip");
        }
    }

    // 4. Add a real 3D `.obj` clip at 4,000..6,000 ms on v2 with animated rotation keyframes!
    let clip_3d = make_clip("clip_3d_title", "3D Cube Title", &cube_obj, 4_000, 2_000);
    app.add_timeline_clip(&project_id, "v2", clip_3d, ClipPlacementMode::Exact, "test")
        .expect("add 3d clip");
    app.set_clip_model3d(
        &project_id,
        "clip_3d_title",
        Model3dClipSpec {
            base_color_hex: "#38bdf8".to_string(),
            transform_keyframes: vec![
                Model3dTransformKeyframeSpec {
                    time_ms: 0,
                    position: [0.0, 0.0, 0.0],
                    rotation_deg: [10.0, 0.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    easing: EasingKind::Linear,
                },
                Model3dTransformKeyframeSpec {
                    time_ms: 2_000,
                    position: [0.0, 0.1, 0.0],
                    rotation_deg: [10.0, 180.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    easing: EasingKind::EaseInOut,
                },
            ],
            ..Default::default()
        },
        "test",
    )
    .expect("set 3d clip keyframes");

    // 5. Add subtitles across the timeline so subtitle burn-in is verified too.
    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "sub_opening".to_string(),
            start_ms: 0,
            end_ms: 2_000,
            text: "テスト字幕：冒頭シーン".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "test",
    )
    .expect("add opening subtitle");
    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "sub_grid".to_string(),
            start_ms: 12_000,
            end_ms: 14_000,
            text: "9画面グリッド確認".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "test",
    )
    .expect("add grid subtitle");

    let timeline = app.get_timeline(&project_id).expect("get timeline");
    let total_clip_count: usize = timeline.tracks.iter().map(|t| t.clips.len()).sum();
    assert!(
        total_clip_count >= 70,
        "expected >= 70 clips on 44s timeline, got {total_clip_count}"
    );
    assert_eq!(timeline.total_duration_ms(), 44_000);

    (project_id, edited_clip_id, vid_a)
}

#[test]
fn scenario_1_and_2_44s_70plus_clips_parallel_cache_and_incremental_invalidation() {
    if !is_media_binary_available(MediaBinary::Ffmpeg)
        || !is_media_binary_available(MediaBinary::Ffprobe)
    {
        eprintln!("skipping smart render cache scenario: ffmpeg/ffprobe unavailable");
        return;
    }

    let tmp_guard = TempDirGuard(unique_temp_dir("full_44s"));
    let fixtures_dir = tmp_guard.0.join("fixtures");
    let cache_dir = tmp_guard.0.join("cache");
    fs::create_dir_all(&fixtures_dir).expect("create fixtures dir");

    let app = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let (project_id, edited_clip_id, _vid_a) = build_44s_70plus_clip_project(&app, &fixtures_dir);

    // 1. Inspect initial plan: 44,000 ms / 2,000 ms = exact 22 segments at 540x960 @ 30fps.
    let initial_plan = app
        .inspect_preview_cache(&project_id, Some("full"))
        .expect("inspect initial cache plan");
    assert_eq!(
        initial_plan.segment_duration_ms,
        PREVIEW_CACHE_SEGMENT_DURATION_MS
    );
    assert_eq!(initial_plan.total_duration_ms, 44_000);
    assert_eq!(initial_plan.total_count, 22);
    assert_eq!(initial_plan.ready_count, 0);
    assert_eq!(initial_plan.width, 540);
    assert_eq!(initial_plan.height, 960);
    assert_eq!(initial_plan.fps, 30);
    assert_eq!(initial_plan.segments.len(), 22);
    assert_eq!(initial_plan.segments[0].start_ms, 0);
    assert_eq!(initial_plan.segments[0].end_ms, 2_000);
    assert_eq!(initial_plan.segments[21].start_ms, 42_000);
    assert_eq!(initial_plan.segments[21].end_ms, 44_000);

    // 2. Render all 22 segments in parallel!
    let t0 = Instant::now();
    let built_plan = app
        .render_preview_cache_blocking(&project_id, Some("full"), Some(0))
        .expect("parallel render all 22 segments");
    let full_build_secs = t0.elapsed().as_secs_f64();
    eprintln!("[Issue #416] Built 22 segments (44s, 70+ clips, 9-up grid + 3D + subs) in {full_build_secs:.2}s");

    assert_eq!(built_plan.ready_count, 22);
    assert_eq!(built_plan.total_count, 22);
    for seg in &built_plan.segments {
        assert_eq!(
            seg.state,
            PreviewCacheSegmentState::Ready,
            "segment #{} should be ready",
            seg.index
        );
        let url = seg
            .media_url
            .as_deref()
            .expect("ready segment must carry media_url");
        assert!(
            url.starts_with("shitateya-media://localhost/preview-cache/"),
            "unexpected media_url: {url}"
        );
        let mp4_path = app
            .resolve_preview_cache_segment_path(&project_id, &seg.hash)
            .expect("segment mp4 must exist on disk");
        assert!(fs::metadata(&mp4_path).expect("mp4 meta").len() > 1_000);
    }

    // 3. Verify key segments with ffprobe: opening+sub (#0), 3D cube (#2), 9-up grid (#6), tail (#21).
    for &idx in &[0_usize, 2, 6, 10, 21] {
        let seg = &built_plan.segments[idx];
        let mp4_path = app
            .resolve_preview_cache_segment_path(&project_id, &seg.hash)
            .expect("resolve probed segment");
        let (w, h, nb_frames, codec) = probe_video_stream(&mp4_path);
        assert_eq!(codec, "h264", "segment #{idx} must be H.264");
        assert_eq!((w, h), (540, 960), "segment #{idx} dimensions mismatch");
        assert!(
            nb_frames >= 55,
            "segment #{idx} must have >= 55 frames (>= 27.5fps), got {nb_frames}"
        );
    }

    // 4. Incremental Dirty Invalidation: edit 1 clip at t=20s..21s (segment #10 ONLY!).
    let hashes_before: Vec<String> = built_plan.segments.iter().map(|s| s.hash.clone()).collect();
    app.update_clip_adjustment(
        &project_id,
        "v1",
        &edited_clip_id,
        ClipColorAdjustment {
            exposure: 0.45,
            contrast: 0.2,
            ..Default::default()
        },
        "test",
    )
    .expect("edit single clip at t=20s");

    let after_edit_plan = app
        .inspect_preview_cache(&project_id, Some("full"))
        .expect("inspect after single-clip edit");
    assert_eq!(after_edit_plan.total_count, 22);
    assert!(
        after_edit_plan.ready_count >= 20,
        "expected >= 20 instant cache hits after editing 1 clip at t=20s, got {}",
        after_edit_plan.ready_count
    );

    let dirty_indices: Vec<u32> = after_edit_plan
        .segments
        .iter()
        .filter(|s| s.state != PreviewCacheSegmentState::Ready)
        .map(|s| s.index)
        .collect();
    assert_eq!(
        dirty_indices,
        vec![10],
        "only segment #10 (20s..22s) should be invalidated"
    );
    for (idx, seg) in after_edit_plan.segments.iter().enumerate() {
        if idx == 10 {
            assert_ne!(seg.hash, hashes_before[idx]);
        } else {
            assert_eq!(seg.hash, hashes_before[idx]);
        }
    }

    // 5. Re-render ONLY the dirty segment #10 and confirm fast incremental rebuild!
    let t_inc = Instant::now();
    let rebuilt_plan = app
        .render_preview_cache_blocking(&project_id, Some("full"), Some(20_000))
        .expect("incremental re-render of dirty segment #10");
    let inc_secs = t_inc.elapsed().as_secs_f64();
    eprintln!("[Issue #416] Re-rendered 1 dirty segment (#10) in {inc_secs:.2}s");
    assert_eq!(rebuilt_plan.ready_count, 22);
    assert!(
        inc_secs < 10.0,
        "incremental single-segment rebuild should finish rapidly, took {inc_secs:.2}s"
    );

    // 6. Bounded disk cache eviction: prune orphaned segment #10 hash + synthetic orphans!
    let project_cache_dir = cache_dir.join(&project_id);
    let synthetic_orphan = project_cache_dir.join("deadbeef00000000deadbeef00000001.mp4");
    fs::write(&synthetic_orphan, vec![0xAA_u8; 64 * 1024]).expect("write synthetic orphan");
    assert!(synthetic_orphan.is_file());

    let prune_outcome = app
        .prune_preview_cache(&project_id, Some("full"), 512 * 1024 * 1024)
        .expect("prune orphans");
    assert!(
        prune_outcome.removed_files >= 2,
        "expected both old segment #10 hash and synthetic orphan pruned, removed {}",
        prune_outcome.removed_files
    );
    assert!(!synthetic_orphan.exists());

    // Strict max-bytes budget enforcement test (cap to 300 KB -> must evict down to <= 300 KB).
    let tight_budget = 300 * 1024_u64;
    let tight_outcome = app
        .prune_preview_cache(&project_id, Some("full"), tight_budget)
        .expect("enforce tight disk budget");
    assert!(
        tight_outcome.remaining_bytes <= tight_budget,
        "remaining cache bytes {} exceeded budget {}",
        tight_outcome.remaining_bytes,
        tight_budget
    );

    // Path traversal rejection checks.
    assert!(app
        .resolve_preview_cache_segment_path("../escape", "abc123")
        .is_none());
    assert!(app
        .resolve_preview_cache_segment_path(&project_id, "../../etc/passwd")
        .is_none());
    assert!(app
        .resolve_preview_cache_segment_path(&project_id, "")
        .is_none());
}
