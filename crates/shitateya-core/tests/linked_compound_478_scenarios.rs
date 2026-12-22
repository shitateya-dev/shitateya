//! 利用者シナリオ: 共通の場面を本編の冒頭・末尾へ共有参照（連動）として 2 か所配置し、
//! 予告には独立した写し（個別編集用）を置いたうえで、共通告知の 1 回編集・キャッシュ無効化・
//! `.sht` 保存再読込・横版 (16:9)／縦版 (9:16) 実 MP4 書き出し・設定版＆衣装例外分離・
//! 循環参照拒否と無破壊継続を実証する（Issue #478）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    build_reframed_sequence_for_variant, detect_compound_cycle, AudioMixPreset,
    ClipColorAdjustment, ClipPlacementMode, ClipSceneSettingRefs, ClipTransform,
    CompoundClipSelectionRef, CompoundInstanceMeta, CreateCompoundClipSpec,
    DuplicateCompoundIndependentSpec, NestedClipPatch, PlaceCompoundReferenceSpec,
    PreviewCacheSegmentState, SubtitleCue, SubtitleStyle, TimelineClip, VideoAspectReframeMode,
    VideoEncodingSettings, VideoVariantTargetSpec,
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
            "shitateya_linked_compound_478_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp dir");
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
    img.save(path).expect("save solid png");
}

fn write_centered_logo_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    let x0 = width / 4;
    let x1 = (width * 3) / 4;
    let y0 = height / 4;
    let y1 = (height * 3) / 4;
    for y in y0..y1 {
        for x in x0..x1 {
            img.put_pixel(x, y, Rgba(rgba));
        }
    }
    img.save(path).expect("save logo png");
}

fn write_tone_wav(path: &Path, duration_ms: u32, freq_hz: f64) {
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
        let sample = ((t * freq_hz * std::f64::consts::TAU).sin() * 9_000.0) as i16;
        buf.extend_from_slice(&sample.to_le_bytes());
        buf.extend_from_slice(&sample.to_le_bytes());
    }
    fs::write(path, buf).expect("write wav");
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

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png")
        .to_rgba8()
}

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
        .expect("run ffmpeg frame extract");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg extract frame {frame_index} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn probe_video_dimensions_and_audio(mp4_path: &Path) -> (u32, u32, bool) {
    let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).expect("ffprobe available");
    let out = Command::new(&ffprobe.path)
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height",
            "-of",
            "json",
            mp4_path.to_str().expect("utf8 mp4 path"),
        ])
        .output()
        .expect("run ffprobe");
    assert!(out.status.success(), "ffprobe failed");
    let parsed: serde_json::Value = serde_json::from_slice(&out.stdout).expect("ffprobe json");
    let streams = parsed["streams"].as_array().expect("streams array");
    let video = streams
        .iter()
        .find(|s| s["codec_type"].as_str() == Some("video"))
        .expect("video stream");
    let has_audio = streams
        .iter()
        .any(|s| s["codec_type"].as_str() == Some("audio"));
    (
        video["width"].as_u64().expect("width") as u32,
        video["height"].as_u64().expect("height") as u32,
        has_audio,
    )
}

fn center_rgb(img: &RgbaImage) -> [u8; 3] {
    let px = img.get_pixel(img.width() / 2, img.height() / 2);
    [px[0], px[1], px[2]]
}

fn assert_is_vivid_red(rgb: [u8; 3], label: &str) {
    assert!(
        rgb[0] >= 180 && rgb[2] <= 100 && rgb[0] > rgb[2] + 90,
        "{label}: expected vivid red logo pixel, got RGB={rgb:?}"
    );
}

fn assert_is_vivid_blue(rgb: [u8; 3], label: &str) {
    assert!(
        rgb[2] >= 180 && rgb[0] <= 100 && rgb[2] > rgb[0] + 90,
        "{label}: expected vivid blue logo pixel, got RGB={rgb:?}"
    );
}

fn assert_is_vivid_green(rgb: [u8; 3], label: &str) {
    assert!(
        rgb[1] >= 130 && rgb[1] > rgb[0] + 50 && rgb[1] > rgb[2] + 40,
        "{label}: expected vivid green body pixel, got RGB={rgb:?}"
    );
}

#[test]
fn scenario_linked_compound_updates_opening_and_ending_while_independent_trailer_stays_isolated_across_reopen_and_multiaspect_export(
) {
    let dir = TempDir::new("linked_vs_independent_e2e");
    let bg_png = dir.path("notice_bg.png");
    let body_png = dir.path("main_body.png");
    let logo_red = dir.path("logo_red.png");
    let logo_blue = dir.path("logo_blue.png");
    let chime_wav = dir.path("chime.wav");
    let sht_path = dir.path("series_ep1_notice_478.sht");
    let cache_dir = dir.path("preview_cache");
    let export_dir = dir.path("exports");
    fs::create_dir_all(&export_dir).expect("create export dir");

    write_solid_png(&bg_png, 640, 360, [28, 32, 44, 255]);
    write_solid_png(&body_png, 640, 360, [34, 182, 84, 255]);
    write_centered_logo_png(&logo_red, 640, 360, [238, 36, 44, 255]);
    write_centered_logo_png(&logo_blue, 640, 360, [32, 108, 244, 255]);
    write_tone_wav(&chime_wav, 2_000, 660.0);

    // 1. 共通告知を作成（背景 + 赤ロゴ + 効果音 + 字幕 + 作品設定の採用版）
    let app1 = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let project = app1
        .create_project(
            "SeriesEp1Notice478".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#14161b".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    app1.add_timeline_clip(
        &pid,
        "v1",
        make_clip("clip_notice_bg", "告知背景", &bg_png, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add notice bg");
    app1.add_timeline_clip(
        &pid,
        "v2",
        make_clip("clip_notice_logo", "告知赤ロゴ", &logo_red, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add notice red logo");
    app1.add_timeline_clip(
        &pid,
        "a_sfx",
        make_clip("clip_notice_sfx", "告知チャイム", &chime_wav, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add notice sfx");
    app1.add_timeline_clip(
        &pid,
        "v1",
        make_clip("clip_main_body", "本編メイン", &body_png, 2_000, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add main body");

    app1.set_clip_scene_settings(
        &pid,
        "clip_notice_bg",
        Some(ClipSceneSettingRefs {
            character_ids: vec!["char_aoi".to_string()],
            location_id: Some("loc_studio".to_string()),
            costume_id: Some("costume_standard".to_string()),
            setting_version: Some("ep1-v1".to_string()),
            costume_override: None,
        }),
        "gui",
    )
    .expect("attach base scene settings");

    let (_, shared_def) = app1
        .create_compound_clip(
            &pid,
            CreateCompoundClipSpec {
                compound_id: Some("compound_notice".to_string()),
                name: Some("共通告知".to_string()),
                selections: vec![
                    CompoundClipSelectionRef {
                        track_id: "v1".to_string(),
                        clip_id: "clip_notice_bg".to_string(),
                    },
                    CompoundClipSelectionRef {
                        track_id: "v2".to_string(),
                        clip_id: "clip_notice_logo".to_string(),
                    },
                    CompoundClipSelectionRef {
                        track_id: "a_sfx".to_string(),
                        clip_id: "clip_notice_sfx".to_string(),
                    },
                ],
            },
            "gui",
        )
        .expect("create shared notice compound");
    assert_eq!(shared_def.id, "compound_notice");

    app1.upsert_compound_nested_subtitle_cue(
        &pid,
        "compound_notice",
        "sub_1",
        SubtitleCue {
            id: "cue_notice".to_string(),
            start_ms: 0,
            end_ms: 2_000,
            text: "共通告知：今夜20時から本編を公開します".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add nested notice subtitle");

    app1.set_compound_instance_metadata(
        &pid,
        "compound_notice",
        Some(CompoundInstanceMeta {
            usage_label: Some("本編 冒頭".to_string()),
            episode_label: Some("第1話 本編".to_string()),
        }),
        "gui",
    )
    .expect("set opening metadata");

    // 2. 本編末尾へ同じ共通告知を共有参照（連動）として 2 か所目配置
    let (_, ending_proxy) = app1
        .place_compound_clip_reference(
            &pid,
            PlaceCompoundReferenceSpec {
                compound_id: "compound_notice".to_string(),
                target_track_id: "v1".to_string(),
                start_ms: 4_000,
                clip_id: Some("notice_ending".to_string()),
                name: Some("共通告知（末尾）".to_string()),
                usage_label: Some("本編 末尾".to_string()),
                episode_label: Some("第1話 本編".to_string()),
                scene_settings: None,
            },
            "gui",
        )
        .expect("place linked notice at ending");
    assert_eq!(ending_proxy.compound_clip_id(), Some("compound_notice"));

    // 3. 予告区間 (6000..8000ms) へ独立した写し（個別編集用）を配置し、
    //    採用版と衣装の例外を分離する
    let (_, trailer_def, trailer_proxy) = app1
        .duplicate_compound_clip_independent(
            &pid,
            DuplicateCompoundIndependentSpec {
                source_compound_id: "compound_notice".to_string(),
                source_clip_id: Some("compound_notice".to_string()),
                target_track_id: "v1".to_string(),
                start_ms: 6_000,
                new_compound_id: Some("compound_trailer".to_string()),
                new_clip_id: Some("notice_trailer".to_string()),
                name: Some("予告専用告知".to_string()),
                usage_label: Some("予告".to_string()),
                episode_label: Some("第1話 予告".to_string()),
                scene_settings_override: Some(ClipSceneSettingRefs {
                    character_ids: Vec::new(),
                    location_id: None,
                    costume_id: None,
                    setting_version: Some("ep1-trailer-v2".to_string()),
                    costume_override: Some("予告専用ジャケット".to_string()),
                }),
            },
            "gui",
        )
        .expect("duplicate independent trailer notice");
    assert_ne!(trailer_def.id, "compound_notice");
    assert_eq!(trailer_proxy.compound_clip_id(), Some("compound_trailer"));

    // 予告側の字幕文言だけ個別に変更
    let trailer_cue_id = trailer_def
        .tracks
        .iter()
        .find_map(|t| t.subtitle_cues.first().map(|c| c.id.clone()))
        .expect("trailer inherited subtitle cue");
    app1.upsert_compound_nested_subtitle_cue(
        &pid,
        "compound_trailer",
        "sub_1",
        SubtitleCue {
            id: trailer_cue_id.clone(),
            start_ms: 0,
            end_ms: 2_000,
            text: "予告限定：来週公開お楽しみに".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("update trailer independent subtitle");

    // 編集前にどの話・どこへ更新が届くか確認（クローズ条件4）
    let shared_impact = app1
        .inspect_compound_usages(&pid, "compound_notice")
        .expect("inspect shared usages");
    assert!(shared_impact.is_shared);
    assert_eq!(shared_impact.usage_count, 2);
    assert_eq!(shared_impact.affected_episodes, vec!["第1話 本編"]);
    assert_eq!(
        shared_impact
            .usages
            .iter()
            .filter_map(|u| u.usage_label.as_deref())
            .collect::<Vec<_>>(),
        vec!["本編 冒頭", "本編 末尾"]
    );

    let trailer_impact = app1
        .inspect_compound_usages(&pid, "compound_trailer")
        .expect("inspect trailer usages");
    assert!(!trailer_impact.is_shared);
    assert_eq!(trailer_impact.usage_count, 1);
    assert_eq!(trailer_impact.affected_episodes, vec!["第1話 予告"]);

    // 4. 変更前のスマートレンダーキャッシュを生成（全 4 区画 Ready）
    let cache_before = app1
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("prepare cache before shared edit");
    assert_eq!(cache_before.total_count, 4);
    assert_eq!(cache_before.ready_count, 4);
    let hashes_before: Vec<String> = cache_before
        .segments
        .iter()
        .map(|s| s.hash.clone())
        .collect();

    // 5. 共通告知の中身（ロゴ PNG と字幕文言と共通設定版）を 1 回だけ編集
    app1.update_compound_nested_clip(
        &pid,
        "compound_notice",
        "v2",
        "clip_notice_logo",
        NestedClipPatch {
            name: Some("告知青ロゴ".to_string()),
            source_path: Some(logo_blue.to_string_lossy().to_string()),
            ..Default::default()
        },
        "gui",
    )
    .expect("swap shared logo to blue");
    app1.upsert_compound_nested_subtitle_cue(
        &pid,
        "compound_notice",
        "sub_1",
        SubtitleCue {
            id: "cue_notice".to_string(),
            start_ms: 0,
            end_ms: 2_000,
            text: "更新告知：明日21時に特別配信へ変更".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("update shared subtitle");
    app1.set_clip_scene_settings(
        &pid,
        "clip_notice_bg",
        Some(ClipSceneSettingRefs {
            character_ids: vec!["char_aoi".to_string()],
            location_id: Some("loc_studio".to_string()),
            costume_id: Some("costume_summer_rev".to_string()),
            setting_version: Some("ep1-v2".to_string()),
            costume_override: None,
        }),
        "gui",
    )
    .expect("update shared scene setting version");

    // キャッシュ無効化チェック: 冒頭 (seg 0) と末尾 (seg 2) だけ無効化され、本編 (seg 1) と予告 (seg 3) はそのまま！
    let cache_after_edit = app1
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect cache after shared edit");
    assert_ne!(cache_after_edit.segments[0].hash, hashes_before[0]);
    assert_eq!(
        cache_after_edit.segments[0].state,
        PreviewCacheSegmentState::Pending
    );
    assert_eq!(cache_after_edit.segments[1].hash, hashes_before[1]);
    assert_eq!(
        cache_after_edit.segments[1].state,
        PreviewCacheSegmentState::Ready
    );
    assert_ne!(cache_after_edit.segments[2].hash, hashes_before[2]);
    assert_eq!(
        cache_after_edit.segments[2].state,
        PreviewCacheSegmentState::Pending
    );
    assert_eq!(cache_after_edit.segments[3].hash, hashes_before[3]);
    assert_eq!(
        cache_after_edit.segments[3].state,
        PreviewCacheSegmentState::Ready
    );

    // 6. `.sht` へ保存して別インスタンスで再読込（クローズ条件2 & 4）
    app1.save_project_to_path(&pid, sht_path.to_str().expect("utf8 sht"))
        .expect("save .sht");

    let app2 = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let reopened = app2
        .open_project_from_path(sht_path.to_str().expect("utf8 sht"), "gui")
        .expect("reopen .sht");
    let pid2 = reopened.document.id.clone();

    let reopened_shared_impact = app2
        .inspect_compound_usages(&pid2, "compound_notice")
        .expect("reopened shared impact");
    assert!(reopened_shared_impact.is_shared);
    assert_eq!(reopened_shared_impact.usage_count, 2);
    assert_eq!(reopened_shared_impact.affected_episodes, vec!["第1話 本編"]);

    let reopened_tl = app2.get_timeline(&pid2).expect("reopened timeline");
    let reopened_trailer_def = reopened_tl
        .compound_definitions
        .get("compound_trailer")
        .expect("reopened trailer def");
    let trailer_sub_text = reopened_trailer_def
        .tracks
        .iter()
        .find_map(|t| t.subtitle_cues.first().map(|c| c.text.as_str()))
        .expect("trailer subtitle");
    assert_eq!(trailer_sub_text, "予告限定：来週公開お楽しみに");

    // 独立した予告の採用版と衣装の例外が保たれていること（クローズ条件4）
    let trailer_bg_settings = reopened_trailer_def
        .clip_scene_settings
        .values()
        .next()
        .expect("trailer nested clip scene settings");
    assert_eq!(
        trailer_bg_settings.setting_version.as_deref(),
        Some("ep1-trailer-v2")
    );
    assert_eq!(
        trailer_bg_settings.costume_override.as_deref(),
        Some("予告専用ジャケット")
    );
    assert_eq!(
        trailer_bg_settings.costume_id.as_deref(),
        Some("costume_standard")
    );

    // 7. 確認再生静止画 PNG で冒頭=青 / 本編=緑 / 末尾=青 / 予告=赤を検証
    let preview_opening = decode_png_rgba(
        &app2
            .render_timeline_frame(&pid2, 1_000, None)
            .expect("render opening preview")
            .bytes,
    );
    let preview_body = decode_png_rgba(
        &app2
            .render_timeline_frame(&pid2, 3_000, None)
            .expect("render body preview")
            .bytes,
    );
    let preview_ending = decode_png_rgba(
        &app2
            .render_timeline_frame(&pid2, 5_000, None)
            .expect("render ending preview")
            .bytes,
    );
    let preview_trailer = decode_png_rgba(
        &app2
            .render_timeline_frame(&pid2, 7_000, None)
            .expect("render trailer preview")
            .bytes,
    );
    assert_is_vivid_blue(center_rgb(&preview_opening), "preview opening (1000ms)");
    assert_is_vivid_green(center_rgb(&preview_body), "preview main body (3000ms)");
    assert_is_vivid_blue(center_rgb(&preview_ending), "preview ending (5000ms)");
    assert_is_vivid_red(center_rgb(&preview_trailer), "preview trailer (7000ms)");

    // 8. 横版 (16:9) と縦版 (9:16) の両 MP4 を実 FFmpeg で書き出して実画素検証（クローズ条件2）
    let variants = vec![
        VideoVariantTargetSpec {
            id: "landscape_16_9".to_string(),
            label: "横版 16:9".to_string(),
            width: 640,
            height: 360,
            reframe_mode: VideoAspectReframeMode::CoverCrop,
            output_suffix: "16x9".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "vertical_9_16".to_string(),
            label: "縦版 9:16".to_string(),
            width: 360,
            height: 640,
            reframe_mode: VideoAspectReframeMode::BlurFill,
            output_suffix: "9x16".to_string(),
            subtitle_safe_reflow: true,
        },
    ];

    // ドメインリフレームでも複合クリップ内字幕が展開・安全圏再配置され、元タイムラインを汚さないこと
    let reframed_9_16 = build_reframed_sequence_for_variant(&reopened_tl, &variants[1]);
    assert!(
        reframed_9_16.compound_definitions.is_empty(),
        "reframed sequence must expand compound definitions before reframing"
    );
    let expanded_sub_texts: Vec<String> = reframed_9_16
        .tracks
        .iter()
        .flat_map(|t| t.subtitle_cues.iter().map(|c| c.text.replace('\n', "")))
        .collect();
    assert!(
        expanded_sub_texts
            .iter()
            .filter(|t| t.contains("更新告知：明日21時に特別配信へ変更"))
            .count()
            == 2,
        "9:16 reframed sequence must contain 2 updated shared notice subtitles, got: {expanded_sub_texts:?}"
    );
    assert!(
        expanded_sub_texts
            .iter()
            .filter(|t| t.contains("予告限定：来週公開お楽しみに"))
            .count()
            == 1,
        "9:16 reframed sequence must preserve 1 independent trailer subtitle, got: {expanded_sub_texts:?}"
    );
    assert_eq!(reopened_tl.compound_definitions.len(), 2);

    let outcomes = app2
        .export_timeline_video_variants(
            &pid2,
            export_dir.to_str().expect("export dir"),
            "series_ep1",
            30,
            AudioMixPreset::FullMix,
            true,
            &variants,
            &VideoEncodingSettings::default(),
        )
        .expect("export 16:9 and 9:16 MP4 variants");
    assert_eq!(outcomes.len(), 2);

    for (outcome, expected_w, expected_h, label) in [
        (&outcomes[0], 640_u32, 360_u32, "16:9 MP4"),
        (&outcomes[1], 360_u32, 640_u32, "9:16 MP4"),
    ] {
        let mp4_path = PathBuf::from(&outcome.output_path);
        let (w, h, has_audio) = probe_video_dimensions_and_audio(&mp4_path);
        assert_eq!((w, h), (expected_w, expected_h), "{label} dimensions");
        assert!(has_audio, "{label} must preserve audio stream");

        // 30fps: frame 30 = 1.0s (冒頭), frame 90 = 3.0s (本編), frame 150 = 5.0s (末尾), frame 210 = 7.0s (予告)
        let f_opening = extract_mp4_frame_rgba(&mp4_path, 30);
        let f_body = extract_mp4_frame_rgba(&mp4_path, 90);
        let f_ending = extract_mp4_frame_rgba(&mp4_path, 150);
        let f_trailer = extract_mp4_frame_rgba(&mp4_path, 210);

        assert_is_vivid_blue(center_rgb(&f_opening), &format!("{label} opening (1.0s)"));
        assert_is_vivid_green(center_rgb(&f_body), &format!("{label} body (3.0s)"));
        assert_is_vivid_blue(center_rgb(&f_ending), &format!("{label} ending (5.0s)"));
        assert_is_vivid_red(center_rgb(&f_trailer), &format!("{label} trailer (7.0s)"));
    }
}

#[test]
fn scenario_unlink_compound_instance_detaches_only_one_placement_preserving_settings_and_other_links(
) {
    let dir = TempDir::new("unlink_instance");
    let bg_png = dir.path("bg.png");
    let logo_red = dir.path("red.png");
    let logo_blue = dir.path("blue.png");
    write_solid_png(&bg_png, 320, 180, [20, 24, 32, 255]);
    write_centered_logo_png(&logo_red, 320, 180, [240, 36, 40, 255]);
    write_centered_logo_png(&logo_blue, 320, 180, [30, 110, 245, 255]);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "UnlinkInstance478".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#101218".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("bg", "背景", &bg_png, 0, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bg");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("logo", "ロゴ", &logo_red, 0, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add logo");
    app.set_clip_scene_settings(
        &pid,
        "bg",
        Some(ClipSceneSettingRefs {
            character_ids: vec!["char_ren".to_string()],
            location_id: Some("loc_stage".to_string()),
            costume_id: Some("costume_base".to_string()),
            setting_version: Some("v1".to_string()),
            costume_override: None,
        }),
        "gui",
    )
    .expect("set base settings");

    app.create_compound_clip(
        &pid,
        CreateCompoundClipSpec {
            compound_id: Some("notice_shared".to_string()),
            name: Some("共通告知".to_string()),
            selections: vec![
                CompoundClipSelectionRef {
                    track_id: "v1".to_string(),
                    clip_id: "bg".to_string(),
                },
                CompoundClipSelectionRef {
                    track_id: "v2".to_string(),
                    clip_id: "logo".to_string(),
                },
            ],
        },
        "gui",
    )
    .expect("create compound");

    // 末尾 (2000ms) と予告 (4000ms) に連動配置
    app.place_compound_clip_reference(
        &pid,
        PlaceCompoundReferenceSpec {
            compound_id: "notice_shared".to_string(),
            target_track_id: "v1".to_string(),
            start_ms: 2_000,
            clip_id: Some("notice_ending".to_string()),
            name: Some("共通告知（末尾）".to_string()),
            usage_label: Some("本編 末尾".to_string()),
            episode_label: Some("第1話 本編".to_string()),
            scene_settings: None,
        },
        "gui",
    )
    .expect("place ending");

    app.place_compound_clip_reference(
        &pid,
        PlaceCompoundReferenceSpec {
            compound_id: "notice_shared".to_string(),
            target_track_id: "v1".to_string(),
            start_ms: 4_000,
            clip_id: Some("notice_trailer".to_string()),
            name: Some("共通告知（予告）".to_string()),
            usage_label: Some("予告".to_string()),
            episode_label: Some("第1話 予告".to_string()),
            scene_settings: Some(ClipSceneSettingRefs {
                setting_version: Some("trailer-v3".to_string()),
                costume_override: Some("予告衣装B".to_string()),
                ..Default::default()
            }),
        },
        "gui",
    )
    .expect("place trailer");

    // 予告だけ連動解除（Make Unique）
    let (_, detached_def) = app
        .unlink_compound_clip_instance(
            &pid,
            "v1",
            "notice_trailer",
            Some("予告専用（独立）".to_string()),
            "gui",
        )
        .expect("unlink trailer instance");
    assert_ne!(detached_def.id, "notice_shared");

    // 元の共通告知を青ロゴへ編集
    app.update_compound_nested_clip(
        &pid,
        "notice_shared",
        "v2",
        "logo",
        NestedClipPatch {
            source_path: Some(logo_blue.to_string_lossy().to_string()),
            ..Default::default()
        },
        "gui",
    )
    .expect("update shared logo");

    let shared_impact = app
        .inspect_compound_usages(&pid, "notice_shared")
        .expect("shared impact");
    assert_eq!(shared_impact.usage_count, 2);

    // 冒頭・末尾は青、独立化した予告は赤のまま＋採用版＆衣装例外保持
    let opening_img = decode_png_rgba(
        &app.render_timeline_frame(&pid, 500, None)
            .expect("render opening")
            .bytes,
    );
    let ending_img = decode_png_rgba(
        &app.render_timeline_frame(&pid, 2_500, None)
            .expect("render ending")
            .bytes,
    );
    let trailer_img = decode_png_rgba(
        &app.render_timeline_frame(&pid, 4_500, None)
            .expect("render trailer")
            .bytes,
    );
    assert_is_vivid_blue(center_rgb(&opening_img), "unlinked test opening");
    assert_is_vivid_blue(center_rgb(&ending_img), "unlinked test ending");
    assert_is_vivid_red(center_rgb(&trailer_img), "unlinked test trailer");

    let tl = app.get_timeline(&pid).expect("timeline");
    let detached_settings = tl
        .compound_definitions
        .get(&detached_def.id)
        .expect("detached def")
        .clip_scene_settings
        .values()
        .next()
        .expect("detached settings");
    assert_eq!(
        detached_settings.setting_version.as_deref(),
        Some("trailer-v3")
    );
    assert_eq!(
        detached_settings.costume_override.as_deref(),
        Some("予告衣装B")
    );

    // 共有インスタンスの片方だけ展開しても、もう片方の共有定義は消えない
    app.decompose_compound_clip(&pid, "v1", "notice_ending", "gui")
        .expect("decompose only ending");
    let tl_after_decompose = app.get_timeline(&pid).expect("tl after decompose");
    assert!(
        tl_after_decompose
            .compound_definitions
            .contains_key("notice_shared"),
        "shared definition must remain while opening still references it"
    );
}

#[test]
fn scenario_cycle_detection_rejects_self_and_mutual_cycles_with_japanese_reason_preserving_valid_state(
) {
    let dir = TempDir::new("cycle_guard");
    let bg_png = dir.path("bg.png");
    let logo_red = dir.path("red.png");
    let logo_blue = dir.path("blue.png");
    let sht_path = dir.path("cycle_guard.sht");
    write_solid_png(&bg_png, 320, 180, [24, 28, 36, 255]);
    write_centered_logo_png(&logo_red, 320, 180, [235, 42, 46, 255]);
    write_centered_logo_png(&logo_blue, 320, 180, [36, 118, 244, 255]);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "CycleGuard478".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#14161b".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("bg_a", "背景A", &bg_png, 0, 1_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bg_a");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("logo_a", "ロゴA", &logo_red, 0, 1_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add logo_a");
    app.create_compound_clip(
        &pid,
        CreateCompoundClipSpec {
            compound_id: Some("scene_a".to_string()),
            name: Some("共通告知".to_string()),
            selections: vec![
                CompoundClipSelectionRef {
                    track_id: "v1".to_string(),
                    clip_id: "bg_a".to_string(),
                },
                CompoundClipSelectionRef {
                    track_id: "v2".to_string(),
                    clip_id: "logo_a".to_string(),
                },
            ],
        },
        "gui",
    )
    .expect("create scene_a");

    let valid_snapshot_before = app.get_timeline(&pid).expect("valid snapshot before cycle");

    // 1. 直接循環 (A -> A): 場面の中へ自分自身を挿入しようとする
    let mut self_proxy = make_clip("bad_self", "自己循環", &bg_png, 0, 1_000);
    self_proxy.source_path = "compound://scene_a".to_string();
    let insert_err = app
        .insert_clip_into_compound(&pid, "scene_a", "v1", self_proxy, "gui")
        .expect_err("self-insertion cycle must be rejected");
    let insert_msg = insert_err.to_string();
    assert!(
        insert_msg.contains("循環") && insert_msg.contains("共通告知"),
        "expected Japanese cycle reason naming scene, got: {insert_msg}"
    );

    // 2. 直接循環 (A -> A): 内部クリップの参照先を自分自身へ書き換えようとする
    let patch_err = app
        .update_compound_nested_clip(
            &pid,
            "scene_a",
            "v2",
            "logo_a",
            NestedClipPatch {
                source_path: Some("compound://scene_a".to_string()),
                ..Default::default()
            },
            "gui",
        )
        .expect_err("self-reference patch must be rejected");
    let patch_msg = patch_err.to_string();
    assert!(
        patch_msg.contains("循環") && patch_msg.contains("共通告知"),
        "expected Japanese cycle reason on patch, got: {patch_msg}"
    );

    // 3. 状態が直前の正常な状態のまま 1 つも壊れておらず、そのまま正常編集・描画を続行できること
    let after_rejected = app.get_timeline(&pid).expect("snapshot after rejection");
    assert_eq!(after_rejected, valid_snapshot_before);

    app.update_compound_nested_clip(
        &pid,
        "scene_a",
        "v2",
        "logo_a",
        NestedClipPatch {
            source_path: Some(logo_blue.to_string_lossy().to_string()),
            ..Default::default()
        },
        "gui",
    )
    .expect("normal edit must still succeed after cycle rejection");
    let frame_after = decode_png_rgba(
        &app.render_timeline_frame(&pid, 500, None)
            .expect("render after recovery")
            .bytes,
    );
    assert_is_vivid_blue(center_rgb(&frame_after), "frame after cycle rejection");

    // 4. 相互循環 (A -> B -> A) 検出と破損 `.sht` の安全な拒否
    app.duplicate_compound_clip_independent(
        &pid,
        DuplicateCompoundIndependentSpec {
            source_compound_id: "scene_a".to_string(),
            source_clip_id: None,
            target_track_id: "v1".to_string(),
            start_ms: 2_000,
            new_compound_id: Some("scene_b".to_string()),
            new_clip_id: Some("clip_scene_b".to_string()),
            name: Some("関連場面B".to_string()),
            usage_label: None,
            episode_label: None,
            scene_settings_override: None,
        },
        "gui",
    )
    .expect("create scene_b");

    // グラフ検出器が A -> B -> A の相互循環を正確に検知すること
    let mut synthetic_defs = app
        .get_timeline(&pid)
        .expect("timeline for cycle graph")
        .compound_definitions;
    synthetic_defs.get_mut("scene_b").expect("scene_b").tracks[0].clips[0].source_path =
        "compound://scene_a".to_string();
    let cycle_path = detect_compound_cycle(&synthetic_defs, "scene_a", "scene_b")
        .expect("A -> B -> A mutual cycle must be detected");
    assert_eq!(cycle_path, vec!["scene_a", "scene_b", "scene_a"]);

    // 改ざんされた相互循環 `.sht` の読込も明確な循環理由で拒否されること
    app.save_project_to_path(&pid, sht_path.to_str().expect("utf8 sht"))
        .expect("save before tamper");
    let raw = fs::read_to_string(&sht_path).expect("read sht");
    let mut json: serde_json::Value = serde_json::from_str(&raw).expect("parse sht");
    json["timeline"]["compound_definitions"]["scene_a"]["tracks"][0]["clips"][0]["source_path"] =
        serde_json::Value::String("compound://scene_b".to_string());
    json["timeline"]["compound_definitions"]["scene_b"]["tracks"][0]["clips"][0]["source_path"] =
        serde_json::Value::String("compound://scene_a".to_string());
    let tampered_path = dir.path("mutual_cycle.sht");
    fs::write(
        &tampered_path,
        serde_json::to_string_pretty(&json).expect("serialize tampered"),
    )
    .expect("write tampered sht");

    let app2 = ShitateyaApp::with_in_memory_presets();
    let mutual_err = app2
        .open_project_from_path(tampered_path.to_str().expect("utf8 tampered"), "gui")
        .expect_err("mutual cycle .sht must be rejected");
    assert!(
        mutual_err.to_string().contains("循環"),
        "expected Japanese mutual cycle reason, got: {mutual_err}"
    );
}
