//! 利用者シナリオ: 場面内素材と設定の収集・不足特定・再リンク（Issue #480）
//!
//! 正本: `docs/system/scenarios/collect-assets-480.md`
//! 検証項目:
//! 1. 本編と複合クリップ（まとめた場面）内の絵・音声を収集し、同名異内容の衝突回避・同一素材再利用・
//!    他作品非公開資料の非混入を確認後、元フォルダを完全削除しても別インスタンスで開き直して
//!    不足 0 件＆音声付き実 MP4 書き出しが一致する。
//! 2. 素材を 1 つ外すと所属場面名（本編／複合クリップ名）と素材名が分かり、負のガード（存在しない置換先・
//!    未使用パス・相対トラバーサル）が安全に拒否され、正しい素材へ再リンクすると全使用箇所が復旧する。
//! 3. `production_context` / `clip_scene_settings`（見本・採用版・カット固有例外）が
//!    `settings_manifest.json` として持ち運ばれ、2 回目再収集で二重収集されず、循環参照でも無限再帰しない。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::asset_links::{
    AssetMove, AssetRelinkRequest, PortableSettingsManifest, PORTABLE_SETTINGS_MANIFEST_FILENAME,
};
use shitateya_core::features::project::domain::production::{
    add_episode_to_series, build_series_membership_context, create_series_record,
    ProductionDeliverableKind,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipSceneSettingRefs, ClipTransform,
    CompoundClipDefinition, CompoundClipSelectionRef, CreateCompoundClipSpec, EncoderSpeed,
    ExportQuality, TimelineClip, TimelineTrack, TrackKind, VideoEncodingSettings, VideoExportSpec,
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
            "shitateya_collect_480_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp test dir");
        let root = fs::canonicalize(&root).unwrap_or(root);
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    fs::create_dir_all(path.parent().unwrap()).expect("mkdir png parent");
    RgbaImage::from_pixel(width, height, Rgba(rgba))
        .save(path)
        .expect("save png");
}

fn write_tone_wav(path: &Path, duration_ms: u32, freq_hz: f64) {
    fs::create_dir_all(path.parent().unwrap()).expect("mkdir wav parent");
    let sample_rate = 16_000_u32;
    let channels = 1_u16;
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
    buf.extend_from_slice(&(sample_rate * u32::from(channels) * 2).to_le_bytes());
    buf.extend_from_slice(&(channels * 2).to_le_bytes());
    buf.extend_from_slice(&bits_per_sample.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..num_frames {
        let t = i as f64 / f64::from(sample_rate);
        let sample = ((t * freq_hz * std::f64::consts::TAU).sin() * 8_000.0) as i16;
        buf.extend_from_slice(&sample.to_le_bytes());
    }
    fs::write(path, buf).expect("write wav");
}

fn probe_has_audio_and_dims(mp4_path: &Path) -> (u32, u32, bool) {
    let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).expect("ffprobe binary");
    let out = Command::new(&ffprobe.path)
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height",
            "-of",
            "json",
        ])
        .arg(mp4_path)
        .output()
        .expect("run ffprobe");
    assert!(
        out.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let parsed: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("parse ffprobe json");
    let streams = parsed["streams"].as_array().expect("streams array");
    let mut w = 0u32;
    let mut h = 0u32;
    let mut has_audio = false;
    for st in streams {
        match st["codec_type"].as_str() {
            Some("video") => {
                w = st["width"].as_u64().unwrap_or(0) as u32;
                h = st["height"].as_u64().unwrap_or(0) as u32;
            }
            Some("audio") => has_audio = true,
            _ => {}
        }
    }
    (w, h, has_audio)
}

fn make_image_clip(
    id: &str,
    name: &str,
    path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: s(path),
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

fn copy_dir_recursive(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).expect("mkdir dst");
    for entry in fs::read_dir(src).expect("read_dir src") {
        let entry = entry.expect("dir entry");
        let ty = entry.file_type().expect("file_type");
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).expect("copy file");
        }
    }
}

fn test_canvas() -> CanvasSpec {
    CanvasSpec {
        width: 320,
        height: 180,
        fps: 6,
        background_hex: "#141518".to_string(),
    }
}

fn default_export_spec(out_path: &Path) -> VideoExportSpec {
    VideoExportSpec {
        output_path: s(out_path),
        width: 320,
        height: 180,
        fps: 6,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn fast_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        crf: Some(16),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    }
}

#[test]
fn issue_480_nested_collect_collision_isolate_and_mp4_export_parity() {
    let ws = TempDir::new("nested_export");
    let bg_a = ws.path("dir_a/bg.png");
    let bg_b = ws.path("dir_b/bg.png");
    let shared_logo = ws.path("common/logo.png");
    let main_audio = ws.path("dir_a/main_bgm.wav");
    let nested_audio = ws.path("dir_c/intro_se.wav");
    let other_secret = ws.path("other_series_private/secret.png");

    // Same filename 'bg.png' with different content.
    write_solid_png(&bg_a, 64, 36, [220, 40, 40, 255]);
    write_solid_png(&bg_b, 64, 36, [40, 60, 220, 255]);
    write_solid_png(&shared_logo, 64, 36, [40, 200, 80, 255]);
    write_tone_wav(&main_audio, 800, 440.0);
    write_tone_wav(&nested_audio, 500, 880.0);
    write_solid_png(&other_secret, 32, 32, [255, 255, 0, 255]);

    let work_dir = ws.path("work");
    fs::create_dir_all(&work_dir).unwrap();
    let project_file = work_dir.join("sakuhin.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project("場面収集テスト".to_string(), test_canvas(), "test")
        .unwrap();
    let pid = snap.document.id;

    // Unsaved project must fail collection.
    assert!(app.collect_project_assets(&pid, "test").is_err());

    let mut tl = app.get_timeline(&pid).unwrap();
    let v1_id = tl
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    let a1_id = tl
        .tracks
        .iter()
        .find(|t| t.kind.is_audio())
        .unwrap()
        .id
        .clone();

    let v1 = tl.tracks.iter_mut().find(|t| t.id == v1_id).unwrap();
    v1.clips
        .push(make_image_clip("clip_main_bg", "本編背景", &bg_a, 0, 400));
    v1.clips.push(make_image_clip(
        "clip_main_logo",
        "本編ロゴ",
        &shared_logo,
        0,
        400,
    ));
    v1.clips.push(make_image_clip(
        "clip_intro_bg",
        "導入背景",
        &bg_b,
        400,
        400,
    ));
    v1.clips.push(make_image_clip(
        "clip_intro_logo",
        "導入ロゴ",
        &shared_logo,
        400,
        400,
    ));

    let a1 = tl.tracks.iter_mut().find(|t| t.id == a1_id).unwrap();
    a1.clips.push(make_image_clip(
        "clip_main_bgm",
        "本編BGM",
        &main_audio,
        0,
        800,
    ));
    a1.clips.push(make_image_clip(
        "clip_intro_se",
        "導入SE",
        &nested_audio,
        400,
        400,
    ));
    app.timeline_flows().restore_timeline(tl).unwrap();

    // Group intro clips into a compound clip ("導入シーン").
    app.create_compound_clip(
        &pid,
        CreateCompoundClipSpec {
            compound_id: Some("cmp_intro".to_string()),
            name: Some("導入シーン".to_string()),
            selections: vec![
                CompoundClipSelectionRef {
                    track_id: v1_id.clone(),
                    clip_id: "clip_intro_bg".to_string(),
                },
                CompoundClipSelectionRef {
                    track_id: v1_id.clone(),
                    clip_id: "clip_intro_logo".to_string(),
                },
                CompoundClipSelectionRef {
                    track_id: a1_id.clone(),
                    clip_id: "clip_intro_se".to_string(),
                },
            ],
        },
        "test",
    )
    .unwrap();

    app.save_project_to_path(&pid, &s(&project_file)).unwrap();

    let before_mp4 = ws.path("before_export.mp4");
    app.export_video_with_encoding(&pid, &default_export_spec(&before_mp4), &fast_encoding())
        .expect("before export");
    let before_probe = probe_has_audio_and_dims(&before_mp4);
    assert_eq!(before_probe, (320, 180, true));

    // Collect assets.
    let report = app.collect_project_assets(&pid, "test").expect("collect");
    assert!(
        report.missing.is_empty(),
        "expected 0 missing, got {:?}",
        report.missing
    );
    assert_eq!(
        report.copied.len(),
        5,
        "bg_a, bg_b, logo(once), main_bgm, intro_se"
    );

    let assets_dir = PathBuf::from(&report.assets_dir);
    assert!(assets_dir.join("bg.png").is_file());
    assert!(assets_dir.join("bg_2.png").is_file());
    assert!(assets_dir.join("logo.png").is_file());
    assert!(assets_dir.join("main_bgm.wav").is_file());
    assert!(assets_dir.join("intro_se.wav").is_file());
    assert!(
        !assets_dir.join("secret.png").exists(),
        "foreign secret leaked"
    );
    assert_ne!(
        fs::read(assets_dir.join("bg.png")).unwrap(),
        fs::read(assets_dir.join("bg_2.png")).unwrap(),
        "collision must preserve both distinct files"
    );

    // Second collect must NOT duplicate files.
    let report2 = app
        .collect_project_assets(&pid, "test")
        .expect("collect 2nd");
    assert!(report2.copied.is_empty(), "2nd collect should copy 0 files");
    assert!(report2.already_inside_count >= 5);

    // Move work folder to isolated location and delete ALL original source dirs.
    let moved_dir = ws.path("isolated_studio");
    copy_dir_recursive(&work_dir, &moved_dir);
    fs::remove_dir_all(&work_dir).unwrap();
    fs::remove_dir_all(ws.path("dir_a")).unwrap();
    fs::remove_dir_all(ws.path("dir_b")).unwrap();
    fs::remove_dir_all(ws.path("dir_c")).unwrap();
    fs::remove_dir_all(ws.path("common")).unwrap();

    // Reopen in fresh ShitateyaApp instance.
    let isolated_app = ShitateyaApp::with_in_memory_presets();
    let moved_project = moved_dir.join("sakuhin.sht");
    let loaded = isolated_app
        .open_project_from_path(&s(&moved_project), "test")
        .unwrap();
    let lid = loaded.document.id;

    let missing_after = isolated_app.list_missing_assets(&lid).unwrap();
    assert!(
        missing_after.is_empty(),
        "expected 0 missing after move: {missing_after:?}"
    );

    let after_mp4 = ws.path("after_export.mp4");
    isolated_app
        .export_video_with_encoding(&lid, &default_export_spec(&after_mp4), &fast_encoding())
        .expect("after isolated export");
    let after_probe = probe_has_audio_and_dims(&after_mp4);
    assert_eq!(
        after_probe, before_probe,
        "isolated MP4 dims/audio must match"
    );
}

#[test]
fn issue_480_missing_asset_scene_localization_relink_and_negative_guards() {
    let ws = TempDir::new("missing_relink");
    let shared_png = ws.path("assets_src/shared.png");
    let backup_png = ws.path("recovered/shared.png");
    write_solid_png(&shared_png, 64, 36, [200, 120, 40, 255]);
    write_solid_png(&backup_png, 64, 36, [200, 120, 40, 255]);

    let project_file = ws.path("proj/ep1.sht");
    fs::create_dir_all(project_file.parent().unwrap()).unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project("不足検知テスト".to_string(), test_canvas(), "test")
        .unwrap();
    let pid = snap.document.id;

    let mut tl = app.get_timeline(&pid).unwrap();
    let v1_id = tl
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    let v1 = tl.tracks.iter_mut().find(|t| t.id == v1_id).unwrap();
    v1.clips.push(make_image_clip(
        "clip_main",
        "本編ロゴ",
        &shared_png,
        0,
        500,
    ));
    v1.clips.push(make_image_clip(
        "clip_nested",
        "子カットロゴ",
        &shared_png,
        500,
        500,
    ));
    app.timeline_flows().restore_timeline(tl).unwrap();

    app.create_compound_clip(
        &pid,
        CreateCompoundClipSpec {
            compound_id: Some("cmp_scene_1".to_string()),
            name: Some("導入シーン".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: v1_id.clone(),
                clip_id: "clip_nested".to_string(),
            }],
        },
        "test",
    )
    .unwrap();
    app.save_project_to_path(&pid, &s(&project_file)).unwrap();

    // Remove the shared file used in BOTH main and nested compound clip.
    fs::remove_file(&shared_png).unwrap();

    let missing = app.list_missing_assets(&pid).unwrap();
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0].used_by.len(), 2);
    assert!(
        missing[0]
            .used_by
            .iter()
            .any(|u| u.compound_name.is_none() && u.name == "本編ロゴ"),
        "expected main timeline usage: {:?}",
        missing[0].used_by
    );
    assert!(
        missing[0]
            .used_by
            .iter()
            .any(|u| u.compound_name.as_deref() == Some("導入シーン") && u.name == "子カットロゴ"),
        "expected nested compound scene name: {:?}",
        missing[0].used_by
    );

    // Negative guards on relink.
    assert!(
        app.relink_missing_assets(
            &pid,
            &AssetRelinkRequest {
                search_dir: None,
                replacements: vec![AssetMove {
                    from: s(&shared_png),
                    to: s(&ws.path("recovered/does_not_exist.png")),
                }],
            },
            "test",
        )
        .is_err(),
        "nonexistent replacement must fail"
    );
    assert!(
        app.relink_missing_assets(
            &pid,
            &AssetRelinkRequest {
                search_dir: None,
                replacements: vec![AssetMove {
                    from: s(&ws.path("unused/ghost.png")),
                    to: s(&backup_png),
                }],
            },
            "test",
        )
        .is_err(),
        "unused source path must fail"
    );
    assert!(
        app.relink_missing_assets(
            &pid,
            &AssetRelinkRequest {
                search_dir: None,
                replacements: vec![AssetMove {
                    from: s(&shared_png),
                    to: "../../etc/passwd".to_string(),
                }],
            },
            "test",
        )
        .is_err(),
        "relative traversal path must fail"
    );

    // Collect with missing asset succeeds without losing references and preserves scene info.
    let col = app.collect_project_assets(&pid, "test").unwrap();
    assert_eq!(col.missing.len(), 1);
    assert!(col.missing[0]
        .used_by
        .iter()
        .any(|u| u.compound_name.as_deref() == Some("導入シーン")));

    // Explicit relink restores BOTH main and nested usages simultaneously.
    let relink = app
        .relink_missing_assets(
            &pid,
            &AssetRelinkRequest {
                search_dir: None,
                replacements: vec![AssetMove {
                    from: s(&shared_png),
                    to: s(&backup_png),
                }],
            },
            "test",
        )
        .unwrap();
    assert_eq!(relink.relinked.len(), 1);
    assert!(relink.still_missing.is_empty());
    assert!(app.list_missing_assets(&pid).unwrap().is_empty());
}

#[test]
fn issue_480_portable_settings_manifest_and_cycle_guard() {
    let ws = TempDir::new("settings_manifest");
    let img_path = ws.path("src/cut.png");
    let foreign_secret = ws.path("other_series/private_bible.json");
    write_solid_png(&img_path, 64, 36, [80, 140, 220, 255]);
    fs::create_dir_all(foreign_secret.parent().unwrap()).unwrap();
    fs::write(
        &foreign_secret,
        r#"{"scope":"foreign_scope_999","secret":true}"#,
    )
    .unwrap();

    let project_file = ws.path("proj/ep1_trailer.sht");
    fs::create_dir_all(project_file.parent().unwrap()).unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project("設定持ち運びテスト".to_string(), test_canvas(), "test")
        .unwrap();
    let pid = snap.document.id;

    // Bind series production context with shared scope "scope_A".
    let mut series = create_series_record(
        "series_a".to_string(),
        "シリーズA",
        "scope_a".to_string(),
        "2026-12-23T00:00:00Z".to_string(),
    )
    .unwrap();
    let ep = add_episode_to_series(
        &mut series,
        "ep_1".to_string(),
        "第1話",
        Some(1),
        "2026-12-23T00:00:00Z".to_string(),
    )
    .unwrap();
    let prod_ctx = build_series_membership_context(
        None,
        "uid_ep1_trailer",
        &series,
        Some(&ep.id),
        ProductionDeliverableKind::Trailer,
        true,
    )
    .unwrap();

    app.project_flows()
        .set_production_context(&pid, Some(prod_ctx))
        .unwrap();

    let mut tl = app.get_timeline(&pid).unwrap();
    let v1_id = tl
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    let v1 = tl.tracks.iter_mut().find(|t| t.id == v1_id).unwrap();
    v1.clips
        .push(make_image_clip("clip_cut1", "カット1", &img_path, 0, 500));
    app.timeline_flows().restore_timeline(tl).unwrap();

    app.set_clip_scene_settings(
        &pid,
        "clip_cut1",
        Some(ClipSceneSettingRefs {
            character_ids: vec!["char_hero".to_string()],
            location_id: Some("loc_port".to_string()),
            costume_id: Some("cos_school".to_string()),
            setting_version: Some("ep1-trailer-v2".to_string()),
            costume_override: Some("予告専用ジャケット".to_string()),
        }),
        "test",
    )
    .unwrap();

    app.save_project_to_path(&pid, &s(&project_file)).unwrap();

    let report = app.collect_project_assets(&pid, "test").unwrap();
    let manifest_path = PathBuf::from(
        report
            .settings_manifest_path
            .as_ref()
            .expect("manifest path"),
    );
    assert!(manifest_path.is_file());
    assert_eq!(
        manifest_path.file_name().and_then(|n| n.to_str()),
        Some(PORTABLE_SETTINGS_MANIFEST_FILENAME)
    );
    assert!(!PathBuf::from(&report.assets_dir)
        .join("private_bible.json")
        .exists());

    // Delete original source dir and inspect manifest standalone.
    fs::remove_dir_all(ws.path("src")).unwrap();
    let manifest: PortableSettingsManifest =
        serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
    assert_eq!(manifest.shared_scope_id.as_deref(), Some("scope_a"));
    assert_eq!(
        manifest.adopted_versions,
        vec!["ep1-trailer-v2".to_string()]
    );
    assert_eq!(
        manifest.referenced_character_ids,
        vec!["char_hero".to_string()]
    );
    assert_eq!(
        manifest.referenced_location_ids,
        vec!["loc_port".to_string()]
    );
    assert_eq!(
        manifest.referenced_costume_ids,
        vec!["cos_school".to_string()]
    );
    assert_eq!(manifest.cut_overrides.len(), 1);
    assert_eq!(
        manifest.cut_overrides[0].costume_override.as_deref(),
        Some("予告専用ジャケット")
    );

    // Re-collecting must NOT treat settings_manifest.json as a media asset.
    let report2 = app.collect_project_assets(&pid, "test").unwrap();
    assert!(report2.copied.is_empty());
    assert!(report2.missing.is_empty());

    // Synthetic cyclic compound definitions must terminate cleanly without stack overflow.
    let mut cyclic_tl = app.get_timeline(&pid).unwrap();
    cyclic_tl.compound_definitions.insert(
        "cyc_a".to_string(),
        CompoundClipDefinition {
            id: "cyc_a".to_string(),
            name: "循環A".to_string(),
            duration_ms: 500,
            revision: 1,
            tracks: vec![TimelineTrack {
                id: "t_a".to_string(),
                name: "V".to_string(),
                kind: TrackKind::Video,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                gain_db: 0.0,
                pan: 0.0,
                clips: vec![make_image_clip(
                    "c_a",
                    "参照B",
                    Path::new("compound://cyc_b"),
                    0,
                    500,
                )],
                subtitle_cues: Vec::new(),
                default_fit_mode: None,
                default_subtitle_style: None,
            }],
            adjustment_clips: Vec::new(),
            audio_split_edits: Vec::new(),
            speed_ramps: Vec::new(),
            styled_transitions: Vec::new(),
            clip_blend_modes: Default::default(),
            clip_audio_dsp: Default::default(),
            clip_model3d: Default::default(),
            clip_scene_overlays: Default::default(),
            clip_advanced_color: Default::default(),
            clip_keyers: Default::default(),
            clip_motion_tracking: Default::default(),
            clip_scene_settings: Default::default(),
            clip_image_sequences: Default::default(),
        },
    );
    cyclic_tl.compound_definitions.insert(
        "cyc_b".to_string(),
        CompoundClipDefinition {
            id: "cyc_b".to_string(),
            name: "循環B".to_string(),
            duration_ms: 500,
            revision: 1,
            tracks: vec![TimelineTrack {
                id: "t_b".to_string(),
                name: "V".to_string(),
                kind: TrackKind::Video,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                gain_db: 0.0,
                pan: 0.0,
                clips: vec![make_image_clip(
                    "c_b",
                    "参照A",
                    Path::new("compound://cyc_a"),
                    0,
                    500,
                )],
                subtitle_cues: Vec::new(),
                default_fit_mode: None,
                default_subtitle_style: None,
            }],
            adjustment_clips: Vec::new(),
            audio_split_edits: Vec::new(),
            speed_ramps: Vec::new(),
            styled_transitions: Vec::new(),
            clip_blend_modes: Default::default(),
            clip_audio_dsp: Default::default(),
            clip_model3d: Default::default(),
            clip_scene_overlays: Default::default(),
            clip_advanced_color: Default::default(),
            clip_keyers: Default::default(),
            clip_motion_tracking: Default::default(),
            clip_scene_settings: Default::default(),
            clip_image_sequences: Default::default(),
        },
    );
    let _ = cyclic_tl.media_sources();
    let _ = cyclic_tl.collect_scene_setting_refs();
}
