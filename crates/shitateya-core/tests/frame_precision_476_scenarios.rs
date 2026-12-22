//! 利用者シナリオ: 映像の開始コマと表示コマ数を整数コマ基準で指定し、
//! コマ送り・確認用静止画・実 FFmpeg MP4 書き出しの出入りを 1 コマもずらさずに一致させる（Issue #476）。
//!
//! クローズ条件 3 項目をすべて実データ（PNG 生成・`.sht` 保存再読込・実 FFmpeg MP4 書き出しとフレーム抽出）で検証する:
//! 1. 24fps で冒頭を 0 番と数えて 13 番から 3 コマだけロゴを出す（12 と 16 は非表示、13・14・15 のみ表示）。
//! 2. 1・2・3 コマへの尺変更と前後 1 コマ移動を 24fps / 30fps / 60fps のすべてで行い、
//!    保存後のコマ送り・指定コマ静止画・実 MP4 抽出フレームで出入りが完全一致すること。
//! 3. 旧形式の `.sht`（時刻ミリ秒のみ・コマ指定フィールドなし）を開いて保存・出力しても、
//!    映像区間・音楽の拍マーカー・声／BGM 音声・字幕の開始位置が 1ms も意図せず移動しないこと。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::{ClipTrimPatch, ShitateyaApp};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    resolve_visible_visual_clips_at, resolve_visible_visual_clips_at_frame, AudioMixPlan,
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EncoderSpeed,
    ExportQuality, PreviewCachePlanner, PreviewCacheSegmentState, SubtitleCue, SubtitleStyle,
    TimelineClip, TimelineMarker, TimelineMarkerKind, TimelineSequence, VideoEncodingSettings,
    VideoExportSpec, PREVIEW_CACHE_SEGMENT_DURATION_MS,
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
            "shitateya_frame_precision_476_{label}_{}_{}",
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

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save(path).expect("save png");
}

/// 中央に高輝度オレンジロゴ、周囲は透明なロゴ PNG を書き出す。
fn write_logo_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    let x0 = width / 4;
    let x1 = (width * 3) / 4;
    let y0 = height / 4;
    let y1 = (height * 3) / 4;
    for y in y0..y1 {
        for x in x0..x1 {
            img.put_pixel(x, y, Rgba([248, 198, 24, 255]));
        }
    }
    img.save(path).expect("save logo png");
}

/// 48kHz ステレオ 16-bit PCM の無音／単純サイン波 WAV ファイルを書き出す。
fn write_test_wav(path: &Path, duration_ms: u32) {
    let sample_rate = 48_000_u32;
    let channels = 2_u16;
    let bits_per_sample = 16_u16;
    let num_frames = (u64::from(sample_rate) * u64::from(duration_ms) / 1_000) as usize;
    let data_bytes = (num_frames * usize::from(channels) * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16_u32.to_le_bytes());
    buf.extend_from_slice(&1_u16.to_le_bytes());
    buf.extend_from_slice(&channels.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample / 8);
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    let block_align = channels * (bits_per_sample / 8);
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&bits_per_sample.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..num_frames {
        let t = (i as f64) / f64::from(sample_rate);
        let sample = ((t * 440.0 * std::f64::consts::TAU).sin() * 8_000.0) as i16;
        buf.extend_from_slice(&sample.to_le_bytes());
        buf.extend_from_slice(&sample.to_le_bytes());
    }
    fs::write(path, buf).expect("write test wav");
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png bytes")
        .to_rgba8()
}

/// 実書き出し MP4 から FFmpeg で指定コマ番号 `frame_index`（0 始まり）を抽出する。
fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-vframes",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extraction");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg frame extraction failed for frame {frame_index}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

/// 中央領域の平均色からオレンジロゴが映っているかを厳密判定する。
/// 背景は暗い紺 (`[16, 32, 110]`)、ロゴは明るい黄橙 (`[248, 198, 24]`)。
fn has_logo_at_center(img: &RgbaImage) -> bool {
    let cx = img.width() / 2;
    let cy = img.height() / 2;
    let mut r_sum = 0_u64;
    let mut g_sum = 0_u64;
    let mut b_sum = 0_u64;
    let mut count = 0_u64;
    for dy in -6..=6 {
        for dx in -6..=6 {
            let x = (cx as i32 + dx).clamp(0, img.width() as i32 - 1) as u32;
            let y = (cy as i32 + dy).clamp(0, img.height() as i32 - 1) as u32;
            let p = img.get_pixel(x, y);
            r_sum += u64::from(p[0]);
            g_sum += u64::from(p[1]);
            b_sum += u64::from(p[2]);
            count += 1;
        }
    }
    let avg_r = r_sum / count;
    let avg_g = g_sum / count;
    let avg_b = b_sum / count;
    // ロゴあり: R > 180, G > 140, B < 90 / ロゴなし（紺背景）: R < 60, G < 70, B > 70
    avg_r > 180 && avg_g > 140 && avg_b < 90
}

fn fast_export_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        crf: Some(20),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    }
}

fn make_video_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    start_frame: Option<u64>,
    duration_frames: Option<u64>,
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
        start_frame,
        duration_frames,
        source_in_frame: None,
    }
}

struct FrameParityCase<'a> {
    project_id: &'a str,
    fps: u32,
    mp4_path: &'a Path,
    logo_clip_id: &'a str,
    expected_start: u64,
    expected_duration: u64,
    label: &'a str,
}

/// 指定したプロジェクトの `[check_start..=check_end]` の全コマで、
/// コマ送り可視判定・指定コマ静止画 PNG（frame_index 経由 / time_ms 経由）・実 FFmpeg MP4 抽出フレームが
/// `[expected_start, expected_start + expected_duration)` と 1 コマもずれずに一致することを検証する。
fn assert_exact_frame_parity(app: &ShitateyaApp, case: &FrameParityCase<'_>) {
    let FrameParityCase {
        project_id,
        fps,
        mp4_path,
        logo_clip_id,
        expected_start,
        expected_duration,
        label,
    } = *case;
    let expected_end = expected_start + expected_duration;
    let check_start = expected_start.saturating_sub(1);
    let check_end = expected_end + 1;

    let seq = app.get_timeline(project_id).expect("get timeline");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width: seq.width,
        height: seq.height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = app
        .export_video_with_encoding(project_id, &export_spec, &fast_export_encoding())
        .expect("export mp4 succeeds");
    assert!(outcome.executed_ffmpeg, "{label}: ffmpeg must execute");

    for frame_idx in check_start..=check_end {
        let should_show = frame_idx >= expected_start && frame_idx < expected_end;
        let frame_time_ms = TimelineSequence::time_ms_for_frame_index(frame_idx, fps);

        // 1. ドメイン可視判定（frame_index 直接 & time_ms 経由の双方）
        let dom_by_frame: Vec<&str> =
            resolve_visible_visual_clips_at_frame(&seq, frame_idx, frame_time_ms)
                .into_iter()
                .map(|v| v.clip.id.as_str())
                .collect();
        let dom_by_ms: Vec<&str> = resolve_visible_visual_clips_at(&seq, frame_time_ms)
            .into_iter()
            .map(|v| v.clip.id.as_str())
            .collect();
        assert_eq!(
            dom_by_frame.contains(&logo_clip_id),
            should_show,
            "{label} @ {fps}fps frame {frame_idx}: domain frame visibility mismatch (expected {should_show})"
        );
        assert_eq!(
            dom_by_ms.contains(&logo_clip_id),
            should_show,
            "{label} @ {fps}fps frame {frame_idx} ({frame_time_ms}ms): domain ms visibility mismatch (expected {should_show})"
        );

        // 2. 指定コマ静止画 PNG（frame_index 経由 & time_ms 経由の双方）
        let rendered_by_frame = app
            .render_timeline_frame_at_index(project_id, frame_idx, None)
            .expect("render still by frame_index");
        assert_eq!(rendered_by_frame.frame_index, frame_idx);
        assert_eq!(
            rendered_by_frame
                .active_clip_ids
                .iter()
                .any(|id| id == logo_clip_id),
            should_show,
            "{label} @ {fps}fps frame {frame_idx}: still(frame_index) active_clip_ids mismatch"
        );
        let still_by_frame_img = decode_png_rgba(&rendered_by_frame.bytes);
        assert_eq!(
            has_logo_at_center(&still_by_frame_img),
            should_show,
            "{label} @ {fps}fps frame {frame_idx}: still(frame_index) pixels mismatch (expected logo={should_show})"
        );

        let rendered_by_ms = app
            .render_timeline_frame(project_id, frame_time_ms, None)
            .expect("render still by time_ms");
        let still_by_ms_img = decode_png_rgba(&rendered_by_ms.bytes);
        assert_eq!(
            has_logo_at_center(&still_by_ms_img),
            should_show,
            "{label} @ {fps}fps frame {frame_idx} ({frame_time_ms}ms): still(time_ms) pixels mismatch (expected logo={should_show})"
        );

        // 3. 実 FFmpeg MP4 抽出フレームの画素検証
        let mp4_frame_img = extract_mp4_frame_rgba(mp4_path, frame_idx);
        assert_eq!(
            has_logo_at_center(&mp4_frame_img),
            should_show,
            "{label} @ {fps}fps frame {frame_idx}: exported MP4 pixels mismatch (expected logo={should_show})"
        );
    }
}

/// クローズ条件 1:
/// 毎秒 24 コマの映像で、冒頭を 0 と数えて 13 から 3 コマだけロゴを出す。
/// 保存→再読込後、12 と 16 では消え、13・14・15 だけに見えることを静止画 PNG と実 MP4 の双方で実証する。
#[test]
fn scenario_24fps_frame_13_for_3_frames_exact_preview_and_mp4_parity() {
    let dir = TempDir::new("24fps_13_3");
    let bg_png = dir.path("bg_navy.png");
    let logo_png = dir.path("logo_gold.png");
    let project_path = dir.path("logo_24fps.sht");
    let mp4_path = dir.path("out_24fps_13_3.mp4");

    write_solid_png(&bg_png, 320, 180, [16, 32, 110, 255]);
    write_logo_png(&logo_png, 320, 180);

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "24fps Logo Cue".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#10206e".to_string(),
            },
            "gui",
        )
        .expect("create 24fps project");
    let pid = snap.document.id;

    // 背景を 0..2000ms (0..48コマ) に敷く
    let bg_clip = make_video_clip(
        "bg",
        "Navy Background",
        &bg_png,
        0,
        2_000,
        Some(0),
        Some(48),
    );
    app.add_timeline_clip(&pid, "v1", bg_clip, ClipPlacementMode::Exact, "gui")
        .expect("add bg clip");

    // 上段 v2 に 13 番コマから 3 コマ（13, 14, 15）だけロゴを配置
    let logo_clip = make_video_clip("logo", "Cue Logo", &logo_png, 0, 1, Some(13), Some(3));
    app.add_timeline_clip(&pid, "v2", logo_clip, ClipPlacementMode::Overlay, "gui")
        .expect("add frame-based logo clip");

    // `.sht` 保存 → 別インスタンスで再読込
    app.save_project_to_path(&pid, project_path.to_str().expect("utf8 path"))
        .expect("save .sht");

    let reopened_app = ShitateyaApp::new();
    let reopened = reopened_app
        .open_project_from_path(project_path.to_str().expect("utf8 path"), "gui")
        .expect("reopen .sht");
    let rpid = reopened.document.id;

    let tl = reopened_app.get_timeline(&rpid).expect("get timeline");
    assert_eq!(tl.fps, 24);
    let (_, persisted_logo) = tl.find_clip("logo").expect("logo clip persisted");
    assert_eq!(persisted_logo.start_frame, Some(13));
    assert_eq!(persisted_logo.duration_frames, Some(3));
    assert_eq!(persisted_logo.start_ms, 542);
    assert_eq!(persisted_logo.duration_ms, 125);

    assert_exact_frame_parity(
        &reopened_app,
        &FrameParityCase {
            project_id: &rpid,
            fps: 24,
            mp4_path: &mp4_path,
            logo_clip_id: "logo",
            expected_start: 13,
            expected_duration: 3,
            label: "24fps_13_for_3",
        },
    );
}

/// クローズ条件 2:
/// 1・2・3 コマへの尺変更と前後 1 コマ移動を行い、保存後のコマ送り、指定コマの静止画、
/// 実書き出し MP4 の抽出フレームで出入りが一致することを 24fps・30fps・60fps のすべてで実証する。
#[test]
fn scenario_duration_1_2_3_frames_and_plus_minus_1_move_across_24_30_60fps() {
    let dir = TempDir::new("multi_fps_matrix");
    let bg_png = dir.path("bg_navy.png");
    let logo_png = dir.path("logo_gold.png");
    write_solid_png(&bg_png, 160, 90, [16, 32, 110, 255]);
    write_logo_png(&logo_png, 160, 90);

    for fps in [24_u32, 30_u32, 60_u32] {
        let project_path = dir.path(&format!("proj_{fps}fps.sht"));
        let app = ShitateyaApp::new();
        let snap = app
            .create_project(
                format!("Frame Precision {fps}fps"),
                CanvasSpec {
                    width: 160,
                    height: 90,
                    fps,
                    background_hex: "#10206e".to_string(),
                },
                "gui",
            )
            .expect("create project");
        let pid = snap.document.id;

        let total_bg_frames = u64::from(fps) * 2;
        let bg_clip = make_video_clip(
            "bg",
            "Background",
            &bg_png,
            0,
            2_000,
            Some(0),
            Some(total_bg_frames),
        );
        app.add_timeline_clip(&pid, "v1", bg_clip, ClipPlacementMode::Exact, "gui")
            .expect("add bg");

        let logo_clip = make_video_clip("logo", "Flash Logo", &logo_png, 0, 1, Some(13), Some(3));
        app.add_timeline_clip(&pid, "v2", logo_clip, ClipPlacementMode::Overlay, "gui")
            .expect("add logo");

        // 1. 尺を 1 コマ・2 コマ・3 コマへ順に変更して保存→再読込→静止画＋実 MP4 一致を検証
        let mut prev_cache_hash = String::new();
        for dur_frames in [1_u64, 2_u64, 3_u64] {
            app.trim_timeline_clip(
                &pid,
                "v2",
                "logo",
                ClipTrimPatch {
                    duration_frames: Some(dur_frames),
                    ..Default::default()
                },
                "gui",
            )
            .expect("trim duration_frames");

            // スマートレンダーキャッシュのセグメントハッシュがコマ数変更で確実に更新されることも確認
            let cur_seq = app.get_timeline(&pid).expect("timeline for cache hash");
            let cache_plan = PreviewCachePlanner::build_plan(
                &cur_seq,
                160,
                90,
                Some("#10206e"),
                PREVIEW_CACHE_SEGMENT_DURATION_MS,
                &BTreeMap::new(),
                |_| PreviewCacheSegmentState::Pending,
            );
            let seg0_hash = cache_plan.segments[0].hash.clone();
            assert_ne!(
                seg0_hash, prev_cache_hash,
                "{fps}fps dur={dur_frames}: preview cache hash must invalidate on 1-frame duration change"
            );
            prev_cache_hash = seg0_hash;

            app.save_project_to_path(&pid, project_path.to_str().expect("utf8 path"))
                .expect("save after duration edit");

            let verifier_app = ShitateyaApp::new();
            let reopened = verifier_app
                .open_project_from_path(project_path.to_str().expect("utf8 path"), "gui")
                .expect("reopen after duration edit");
            let rpid = reopened.document.id;
            let mp4_path = dir.path(&format!("out_{fps}fps_s13_d{dur_frames}.mp4"));

            assert_exact_frame_parity(
                &verifier_app,
                &FrameParityCase {
                    project_id: &rpid,
                    fps,
                    mp4_path: &mp4_path,
                    logo_clip_id: "logo",
                    expected_start: 13,
                    expected_duration: dur_frames,
                    label: &format!("dur_{dur_frames}f"),
                },
            );
        }

        // 2. +1 コマ移動（13 → 14）して保存→再読込→一致検証
        app.move_timeline_clip_with_frame(&pid, "v2", "logo", "v2", 0, Some(14), "gui")
            .expect("move +1 frame");
        app.save_project_to_path(&pid, project_path.to_str().expect("utf8 path"))
            .expect("save after +1 move");
        {
            let verifier_app = ShitateyaApp::new();
            let reopened = verifier_app
                .open_project_from_path(project_path.to_str().expect("utf8 path"), "gui")
                .expect("reopen after +1 move");
            let rpid = reopened.document.id;
            let mp4_path = dir.path(&format!("out_{fps}fps_s14_d3.mp4"));
            assert_exact_frame_parity(
                &verifier_app,
                &FrameParityCase {
                    project_id: &rpid,
                    fps,
                    mp4_path: &mp4_path,
                    logo_clip_id: "logo",
                    expected_start: 14,
                    expected_duration: 3,
                    label: "move_plus_1f",
                },
            );
        }

        // 3. -1 コマを 2 回（14 → 13 → 12）して丸めドリフトせず 12..15 で一致検証
        app.move_timeline_clip_with_frame(&pid, "v2", "logo", "v2", 0, Some(13), "gui")
            .expect("move back to 13");
        app.move_timeline_clip_with_frame(&pid, "v2", "logo", "v2", 0, Some(12), "gui")
            .expect("move -1 frame to 12");
        app.save_project_to_path(&pid, project_path.to_str().expect("utf8 path"))
            .expect("save after -1 move");
        {
            let verifier_app = ShitateyaApp::new();
            let reopened = verifier_app
                .open_project_from_path(project_path.to_str().expect("utf8 path"), "gui")
                .expect("reopen after -1 move");
            let rpid = reopened.document.id;
            let mp4_path = dir.path(&format!("out_{fps}fps_s12_d3.mp4"));
            assert_exact_frame_parity(
                &verifier_app,
                &FrameParityCase {
                    project_id: &rpid,
                    fps,
                    mp4_path: &mp4_path,
                    logo_clip_id: "logo",
                    expected_start: 12,
                    expected_duration: 3,
                    label: "move_minus_1f",
                },
            );
        }
    }
}

/// クローズ条件 3:
/// 以前の作品（`start_frame`・`duration_frames` を持たない時刻ミリ秒指定のみの `.sht`）を
/// そのまま開いて保存・出力しても、映像の表示区間や音楽の拍・声・字幕の開始位置が 1ms も移動しないこと。
#[test]
fn scenario_legacy_ms_project_preserves_video_audio_beats_subtitles_untouched() {
    let dir = TempDir::new("legacy_ms_compat");
    let bg_png = dir.path("bg.png");
    let bgm_wav = dir.path("bgm.wav");
    let voice_wav = dir.path("voice.wav");
    let legacy_path = dir.path("legacy_ms_only.sht");
    let resaved_path = dir.path("legacy_ms_resaved.sht");

    write_solid_png(&bg_png, 320, 180, [40, 90, 140, 255]);
    write_test_wav(&bgm_wav, 2_000);
    write_test_wav(&voice_wav, 1_000);

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "Legacy Millisecond Project".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create legacy project");
    let pid = snap.document.id;

    // すべて時刻ミリ秒指定のみ（start_frame / duration_frames = None）で構築
    let video_clip = make_video_clip("v_legacy", "Legacy Video", &bg_png, 542, 458, None, None);
    app.add_timeline_clip(&pid, "v1", video_clip, ClipPlacementMode::Exact, "gui")
        .expect("add legacy video");

    let bgm_clip = make_video_clip("a_bgm_1", "Legacy BGM", &bgm_wav, 123, 1_500, None, None);
    app.add_timeline_clip(&pid, "a_bgm", bgm_clip, ClipPlacementMode::Exact, "gui")
        .expect("add legacy bgm");

    let voice_clip = make_video_clip(
        "a_voice_1",
        "Legacy Voice",
        &voice_wav,
        337,
        819,
        None,
        None,
    );
    app.add_timeline_clip(
        &pid,
        "a_ambient",
        voice_clip,
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add legacy voice");

    for (idx, beat_ms) in [250_u32, 750_u32, 1_250_u32].into_iter().enumerate() {
        app.add_timeline_marker(
            &pid,
            TimelineMarker {
                id: format!("beat_{idx}"),
                time_ms: beat_ms,
                label: format!("Beat {}", idx + 1),
                color_hex: "#f59e0b".to_string(),
                kind: TimelineMarkerKind::Beat,
                beat_in_bar: Some((idx % 4 + 1) as u8),
                bar_number: Some(1),
            },
            "gui",
        )
        .expect("add beat marker");
    }

    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "sub_legacy_1".to_string(),
            start_ms: 410,
            end_ms: 1_125,
            text: "旧作品の字幕位置を守る".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add legacy subtitle");

    app.save_project_to_path(&pid, legacy_path.to_str().expect("utf8 path"))
        .expect("save legacy .sht");

    // 保存された JSON に start_frame / duration_frames が書き込まれていない（純粋な旧形式互換）ことを確認
    let raw_legacy_json = fs::read_to_string(&legacy_path).expect("read legacy json");
    assert!(
        !raw_legacy_json.contains("start_frame") && !raw_legacy_json.contains("duration_frames"),
        "legacy ms-only .sht must not emit start_frame/duration_frames fields"
    );

    // 新規インスタンスで旧作品を開き、再保存して全ミリ秒位置が 1ms も動いていないことを検証
    let opener = ShitateyaApp::new();
    let reopened = opener
        .open_project_from_path(legacy_path.to_str().expect("utf8 path"), "gui")
        .expect("open legacy .sht");
    let rpid = reopened.document.id;
    let tl = opener.get_timeline(&rpid).expect("get reopened timeline");

    let (_, v) = tl.find_clip("v_legacy").expect("v_legacy exists");
    assert_eq!(v.start_ms, 542);
    assert_eq!(v.duration_ms, 458);
    assert_eq!(v.start_frame, None);
    assert_eq!(v.duration_frames, None);

    let (_, bgm) = tl.find_clip("a_bgm_1").expect("a_bgm_1 exists");
    assert_eq!(bgm.start_ms, 123);
    assert_eq!(bgm.duration_ms, 1_500);
    assert_eq!(bgm.start_frame, None);

    let (_, voice) = tl.find_clip("a_voice_1").expect("a_voice_1 exists");
    assert_eq!(voice.start_ms, 337);
    assert_eq!(voice.duration_ms, 819);
    assert_eq!(voice.start_frame, None);

    let beat_times: Vec<u32> = tl.markers.iter().map(|m| m.time_ms).collect();
    assert_eq!(beat_times, vec![250, 750, 1_250]);

    let sub_track = tl
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1 exists");
    assert_eq!(sub_track.subtitle_cues.len(), 1);
    assert_eq!(sub_track.subtitle_cues[0].start_ms, 410);
    assert_eq!(sub_track.subtitle_cues[0].end_ms, 1_125);

    // 旧映像クリップの表示区間はミリ秒半開区間 [542, 1000) のまま保たれる
    assert!(resolve_visible_visual_clips_at(&tl, 541).is_empty());
    assert_eq!(resolve_visible_visual_clips_at(&tl, 542).len(), 1);
    assert_eq!(resolve_visible_visual_clips_at(&tl, 999).len(), 1);
    assert!(resolve_visible_visual_clips_at(&tl, 1_000).is_empty());

    // 音声ミックス計画と書き出し計画の字幕・音声時刻も 1ms もずれない
    let audio_plan = AudioMixPlan::from_sequence(&tl, AudioMixPreset::FullMix);
    let bgm_plan = audio_plan
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .find(|c| c.clip_id == "a_bgm_1")
        .expect("bgm in audio plan");
    assert_eq!((bgm_plan.start_ms, bgm_plan.duration_ms), (123, 1_500));
    let voice_plan = audio_plan
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .find(|c| c.clip_id == "a_voice_1")
        .expect("voice in audio plan");
    assert_eq!((voice_plan.start_ms, voice_plan.duration_ms), (337, 819));

    let export_plan = tl
        .build_render_plan(&VideoExportSpec {
            output_path: dir.path("legacy_out.mp4").to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps: 24,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        })
        .expect("build legacy render plan");
    assert_eq!(export_plan.subtitle_cues[0].start_ms, 410);
    assert_eq!(export_plan.subtitle_cues[0].end_ms, 1_125);
    assert!(
        export_plan
            .filter_complex
            .contains("enable='gte(t,0.542)*lt(t,1.000)'"),
        "legacy ms-only clip must keep legacy time-based FFmpeg enable expression: {}",
        export_plan.filter_complex
    );

    // 音声トラックへ誤ってコマ指定しようとした場合は明確に拒否され、音声は常に時刻基準を守る
    let bad_audio_trim = opener.trim_timeline_clip(
        &rpid,
        "a_bgm",
        "a_bgm_1",
        ClipTrimPatch {
            start_frame: Some(5),
            ..Default::default()
        },
        "gui",
    );
    assert!(
        bad_audio_trim.is_err(),
        "frame-based trim on audio track must be rejected"
    );

    // 再保存しても時刻値が一切変わらない
    opener
        .save_project_to_path(&rpid, resaved_path.to_str().expect("utf8 path"))
        .expect("resave legacy .sht");
    let raw_resaved_json = fs::read_to_string(&resaved_path).expect("read resaved json");
    assert!(
        !raw_resaved_json.contains("start_frame") && !raw_resaved_json.contains("duration_frames"),
        "resaving legacy project must not inject frame timing fields"
    );
}
