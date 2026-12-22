//! 利用者シナリオ: ひとまとめにした場面（1段ネスト複合クリップ）を `.sht` 保存→別インスタンス再読込→
//! 再生済みキャッシュ無効化→ロゴ差し替え→確認再生＆実 FFmpeg MP4 一致→Undo→展開→作品設定保持（Issue #477）。
//!
//! クローズ条件 4 項目すべてを実ファイル・実キャッシュ・実 FFmpeg で検証する:
//! 1. まとめた場面を `.sht` 保存し、別インスタンスの `ShitateyaApp` で開き直しても中の映像・ロゴ・音を個別に選べる。
//! 2. 変更前にスマートレンダーキャッシュを生成（再生済み区間）し、ロゴだけを青ロゴへ差し替えると、
//!    該当区間のキャッシュが自動無効化されて古い赤ロゴが残らず、親タイムラインの確認再生静止画 PNG と
//!    実書き出し MP4 の双方に青ロゴが出て PSNR >= 36dB / SSIM >= 0.98 で一致し、音声ストリームも保たれる。
//! 3. Undo で元の赤ロゴへ戻り、確認再生・キャッシュ・実 MP4 が再び赤ロゴと一致し、前後の場面・音の位置・全体の長さが変わらない。
//! 4. カットに付いた人物・場所・衣装の指定が複合化→保存再読込→内部編集→Undo→展開をまたいで残り、
//!    設定・複合クリップを持たない旧形式 `.sht` も従来どおり開ける。さらに 2 段ネスト・自己参照は安全に弾く。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPlan, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipSceneSettingRefs,
    ClipTransform, CompoundClipSelectionRef, CreateCompoundClipSpec, EncoderSpeed, ExportQuality,
    NestedClipPatch, PreviewCacheSegmentState, TimelineClip, VideoEncodingSettings,
    VideoExportSpec,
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
            "shitateya_compound_clip_477_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp test dir");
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

/// 中央に単色ロゴ矩形、周囲は透明なロゴ PNG を生成する。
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

/// 48kHz ステレオ 16-bit PCM のサイン波 WAV ファイルを生成する。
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
    fs::write(path, buf).expect("write test wav");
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
        .expect("run ffmpeg frame extraction");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg extract frame {frame_index} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn probe_has_audio_stream(mp4_path: &Path) -> bool {
    let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).expect("ffprobe available");
    let out = Command::new(&ffprobe.path)
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_type,sample_rate",
            "-of",
            "csv=p=0",
        ])
        .arg(mp4_path)
        .output()
        .expect("run ffprobe for audio");
    assert!(out.status.success(), "ffprobe audio failed");
    String::from_utf8_lossy(&out.stdout).contains("audio")
}

fn center_avg_rgb(img: &RgbaImage) -> (u8, u8, u8) {
    let cx = img.width() / 2;
    let cy = img.height() / 2;
    let (mut r, mut g, mut b, mut n) = (0_u64, 0_u64, 0_u64, 0_u64);
    for dy in -8..=8 {
        for dx in -8..=8 {
            let x = (cx as i32 + dx).clamp(0, img.width() as i32 - 1) as u32;
            let y = (cy as i32 + dy).clamp(0, img.height() as i32 - 1) as u32;
            let p = img.get_pixel(x, y);
            r += u64::from(p[0]);
            g += u64::from(p[1]);
            b += u64::from(p[2]);
            n += 1;
        }
    }
    ((r / n) as u8, (g / n) as u8, (b / n) as u8)
}

fn is_red_logo(rgb: (u8, u8, u8)) -> bool {
    rgb.0 > 180 && rgb.1 < 90 && rgb.2 < 90
}

fn is_blue_logo(rgb: (u8, u8, u8)) -> bool {
    rgb.2 > 180 && rgb.0 < 90 && rgb.1 < 140
}

fn compute_psnr_and_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
    let (w, h) = a.dimensions();
    let total_pixels = f64::from(w) * f64::from(h);

    let mut mse_sum = 0.0_f64;
    let mut mean_a = 0.0_f64;
    let mut mean_b = 0.0_f64;
    let mut luma_a = Vec::with_capacity((w * h) as usize);
    let mut luma_b = Vec::with_capacity((w * h) as usize);

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse_sum += diff * diff;
        }
        let ya = 0.299 * f64::from(pa[0]) + 0.587 * f64::from(pa[1]) + 0.114 * f64::from(pa[2]);
        let yb = 0.299 * f64::from(pb[0]) + 0.587 * f64::from(pb[1]) + 0.114 * f64::from(pb[2]);
        mean_a += ya;
        mean_b += yb;
        luma_a.push(ya);
        luma_b.push(yb);
    }

    let mse = mse_sum / (total_pixels * 3.0);
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0_f64 / mse).log10()
    };

    mean_a /= total_pixels;
    mean_b /= total_pixels;
    let mut var_a = 0.0_f64;
    let mut var_b = 0.0_f64;
    let mut cov_ab = 0.0_f64;
    for (&ya, &yb) in luma_a.iter().zip(luma_b.iter()) {
        let da = ya - mean_a;
        let db = yb - mean_b;
        var_a += da * da;
        var_b += db * db;
        cov_ab += da * db;
    }
    var_a /= total_pixels;
    var_b /= total_pixels;
    cov_ab /= total_pixels;

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let ssim = ((2.0 * mean_a * mean_b + c1) * (2.0 * cov_ab + c2))
        / ((mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2));
    (psnr, ssim)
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
fn scenario_compound_save_reopen_swap_logo_cache_invalidation_export_parity_and_undo() {
    let dir = TempDir::new("full_e2e");
    let width = 640_u32;
    let height = 360_u32;
    let fps = 30_u32;

    let before_png = dir.path("before_scene.png");
    let scene_bg_png = dir.path("scene_bg.png");
    let after_png = dir.path("after_scene.png");
    let red_logo_png = dir.path("logo_red.png");
    let blue_logo_png = dir.path("logo_blue.png");
    let voice_wav = dir.path("scene_voice.wav");
    let bgm_wav = dir.path("main_bgm.wav");
    let project_sht = dir.path("opening_reuse.sht");
    let cache_dir = dir.path("preview_cache");

    write_solid_png(&before_png, width, height, [42, 48, 56, 255]);
    write_solid_png(&scene_bg_png, width, height, [20, 32, 68, 255]);
    write_solid_png(&after_png, width, height, [24, 72, 64, 255]);
    write_centered_logo_png(&red_logo_png, width, height, [235, 36, 36, 255]);
    write_centered_logo_png(&blue_logo_png, width, height, [32, 92, 240, 255]);
    write_tone_wav(&voice_wav, 3_000, 440.0);
    write_tone_wav(&bgm_wav, 7_000, 220.0);

    // 1. セッション1: 本編を構成し、対象場面（映像＋赤ロゴ＋声）を 1 段の複合クリップにまとめて `.sht` 保存
    let app1 = ShitateyaApp::new().with_preview_cache_dir(&cache_dir);
    let created = app1
        .create_project(
            "OpeningReuse477".to_string(),
            CanvasSpec {
                width,
                height,
                fps,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid1 = created.document.id;

    app1.add_timeline_clip(
        &pid1,
        "v1",
        make_clip("clip_before", "前の場面", &before_png, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip_before");
    app1.add_timeline_clip(
        &pid1,
        "v1",
        make_clip("clip_scene_bg", "場面背景", &scene_bg_png, 2_000, 3_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip_scene_bg");
    app1.add_timeline_clip(
        &pid1,
        "v1",
        make_clip("clip_after", "後の場面", &after_png, 5_000, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip_after");
    app1.add_timeline_clip(
        &pid1,
        "v2",
        make_clip("clip_logo", "赤ロゴ", &red_logo_png, 2_000, 3_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip_logo");
    app1.add_timeline_clip(
        &pid1,
        "a_ambient",
        make_clip("clip_voice", "場面ナレーション", &voice_wav, 2_000, 3_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip_voice");
    app1.add_timeline_clip(
        &pid1,
        "a_bgm",
        make_clip("clip_bgm", "本編BGM", &bgm_wav, 0, 7_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip_bgm");

    // 作品設定（人物・場所・衣装の指定）をカットへ付与（クローズ条件4）
    let expected_settings = ClipSceneSettingRefs {
        character_ids: vec!["char_hana".to_string(), "char_ren".to_string()],
        location_id: Some("loc_station_rooftop".to_string()),
        costume_id: Some("costume_winter_coat".to_string()),
        ..Default::default()
    };
    app1.set_clip_scene_settings(
        &pid1,
        "clip_scene_bg",
        Some(expected_settings.clone()),
        "gui",
    )
    .expect("attach scene settings");

    let (tl_after_nest, compound_def) = app1
        .create_compound_clip(
            &pid1,
            CreateCompoundClipSpec {
                compound_id: Some("cmp_opening".to_string()),
                name: Some("オープニング場面".to_string()),
                selections: vec![
                    CompoundClipSelectionRef {
                        track_id: "v1".to_string(),
                        clip_id: "clip_scene_bg".to_string(),
                    },
                    CompoundClipSelectionRef {
                        track_id: "v2".to_string(),
                        clip_id: "clip_logo".to_string(),
                    },
                    CompoundClipSelectionRef {
                        track_id: "a_ambient".to_string(),
                        clip_id: "clip_voice".to_string(),
                    },
                ],
            },
            "gui",
        )
        .expect("create compound clip");

    assert_eq!(compound_def.id, "cmp_opening");
    assert_eq!(compound_def.duration_ms, 3_000);
    assert_eq!(tl_after_nest.total_duration_ms(), 7_000);
    let (_, before_c) = tl_after_nest.find_clip("clip_before").expect("before clip");
    let (_, after_c) = tl_after_nest.find_clip("clip_after").expect("after clip");
    let (_, bgm_c) = tl_after_nest.find_clip("clip_bgm").expect("bgm clip");
    assert_eq!((before_c.start_ms, before_c.duration_ms), (0, 2_000));
    assert_eq!((after_c.start_ms, after_c.duration_ms), (5_000, 2_000));
    assert_eq!((bgm_c.start_ms, bgm_c.duration_ms), (0, 7_000));

    app1.save_project_to_path(&pid1, project_sht.to_str().expect("utf8 sht"))
        .expect("save .sht with compound clip");
    drop(app1);

    // 2. セッション2（翌日・完全に別インスタンスの ShitateyaApp で `.sht` を開き直す）
    let app2 = ShitateyaApp::new().with_preview_cache_dir(&cache_dir);
    let reopened = app2
        .open_project_from_path(project_sht.to_str().expect("utf8 sht"), "gui")
        .expect("reopen .sht in fresh app");
    let pid2 = reopened.document.id;

    let tl_reopened = app2.get_timeline(&pid2).expect("get reopened timeline");
    assert_eq!(tl_reopened.total_duration_ms(), 7_000);
    let reopened_def = tl_reopened
        .compound_definitions
        .get("cmp_opening")
        .expect("compound definition persisted in .sht");
    assert_eq!(reopened_def.name, "オープニング場面");
    assert_eq!(reopened_def.duration_ms, 3_000);

    // クローズ条件1: 中の映像・ロゴ・音を個別に選択・取得できる
    let (bg_track, bg_clip) = reopened_def
        .find_clip("clip_scene_bg")
        .expect("nested video clip selectable");
    let (logo_track, logo_clip) = reopened_def
        .find_clip("clip_logo")
        .expect("nested logo clip selectable");
    let (voice_track, voice_clip) = reopened_def
        .find_clip("clip_voice")
        .expect("nested audio clip selectable");
    assert_eq!(bg_track.id, "v1");
    assert_eq!(logo_track.id, "v2");
    assert_eq!(voice_track.id, "a_ambient");
    assert_eq!(bg_clip.start_ms, 0);
    assert_eq!(logo_clip.start_ms, 0);
    assert_eq!(voice_clip.start_ms, 0);

    // クローズ条件4: 保存・再読込しても人物・場所・衣装の指定が元のカットに残っている
    assert_eq!(
        tl_reopened.clip_scene_settings_for("clip_scene_bg"),
        Some(&expected_settings)
    );

    // 3. 変更前にスマートレンダーキャッシュを生成（再生済み区間を再現）
    let cache_before = app2
        .render_preview_cache_blocking(&pid2, Some("full"), Some(0))
        .expect("render initial smart preview cache");
    assert_eq!(cache_before.total_count, 4); // [0..2s), [2..4s), [4..6s), [6..7s)
    assert_eq!(cache_before.ready_count, 4);
    let hashes_before: Vec<String> = cache_before
        .segments
        .iter()
        .map(|seg| seg.hash.clone())
        .collect();

    // キャッシュ済みセグメント1 (2000..4000ms) と親プレビュー静止画の両方に赤ロゴが映っている
    let seg1_mp4_before = app2
        .resolve_preview_cache_segment_path(&pid2, &hashes_before[1])
        .expect("cached segment 1 mp4 exists");
    let seg1_frame_before = extract_mp4_frame_rgba(&seg1_mp4_before, 30); // local 1.0s => global 3.0s
    assert!(
        is_red_logo(center_avg_rgb(&seg1_frame_before)),
        "expected red logo in pre-edit cached segment, got {:?}",
        center_avg_rgb(&seg1_frame_before)
    );
    let preview_before = app2
        .render_timeline_frame(&pid2, 3_000, None)
        .expect("render preview frame before swap");
    let preview_before_img = decode_png_rgba(&preview_before.bytes);
    assert!(
        is_red_logo(center_avg_rgb(&preview_before_img)),
        "expected red logo in preview before swap, got {:?}",
        center_avg_rgb(&preview_before_img)
    );

    // 4. 複合クリップ内のロゴだけを青ロゴ PNG へ差し替え（クローズ条件2）
    let tl_swapped = app2
        .update_compound_nested_clip(
            &pid2,
            "cmp_opening",
            "v2",
            "clip_logo",
            NestedClipPatch {
                name: Some("青ロゴ".to_string()),
                source_path: Some(blue_logo_png.to_string_lossy().to_string()),
                ..Default::default()
            },
            "gui",
        )
        .expect("swap nested logo to blue");
    assert_eq!(tl_swapped.total_duration_ms(), 7_000);

    // キャッシュ無効化を検証: 複合クリップ重なり区間 (seg 1, seg 2) のみハッシュ変化＆Pending化、
    // 無関係な seg 0 (0..2s) と seg 3 (6..7s) はキャッシュヒットのまま維持される
    let cache_invalidated = app2
        .inspect_preview_cache(&pid2, Some("full"))
        .expect("inspect preview cache immediately after logo swap");
    assert_eq!(cache_invalidated.segments[0].hash, hashes_before[0]);
    assert_eq!(
        cache_invalidated.segments[0].state,
        PreviewCacheSegmentState::Ready
    );
    assert_ne!(
        cache_invalidated.segments[1].hash, hashes_before[1],
        "segment 1 [2..4s) overlapping compound clip MUST invalidate"
    );
    assert_eq!(
        cache_invalidated.segments[1].state,
        PreviewCacheSegmentState::Pending
    );
    assert_ne!(
        cache_invalidated.segments[2].hash, hashes_before[2],
        "segment 2 [4..6s) overlapping compound clip MUST invalidate"
    );
    assert_eq!(
        cache_invalidated.segments[2].state,
        PreviewCacheSegmentState::Pending
    );
    assert_eq!(cache_invalidated.segments[3].hash, hashes_before[3]);
    assert_eq!(
        cache_invalidated.segments[3].state,
        PreviewCacheSegmentState::Ready
    );

    // 変更済みセグメントを再生成し、古い赤ロゴが残らず新しい青ロゴが描画されることを実フレームで確認
    let cache_after_swap = app2
        .render_preview_cache_blocking(&pid2, Some("full"), Some(2_000))
        .expect("re-render invalidated cache segments");
    assert_eq!(cache_after_swap.ready_count, 4);
    let seg1_mp4_blue = app2
        .resolve_preview_cache_segment_path(&pid2, &cache_after_swap.segments[1].hash)
        .expect("re-rendered blue segment 1 mp4 exists");
    let seg1_frame_blue = extract_mp4_frame_rgba(&seg1_mp4_blue, 30);
    assert!(
        is_blue_logo(center_avg_rgb(&seg1_frame_blue)),
        "expected blue logo in refreshed cache segment, got {:?}",
        center_avg_rgb(&seg1_frame_blue)
    );

    // 親タイムライン確認再生静止画 PNG と実 FFmpeg MP4 書き出しの完全一致を検証
    let preview_blue = app2
        .render_timeline_frame(&pid2, 3_000, None)
        .expect("render preview frame after blue swap");
    let preview_blue_img = decode_png_rgba(&preview_blue.bytes);
    assert!(
        is_blue_logo(center_avg_rgb(&preview_blue_img)),
        "expected blue logo in parent preview PNG, got {:?}",
        center_avg_rgb(&preview_blue_img)
    );

    let export_blue_mp4 = dir.path("export_blue.mp4");
    let export_blue_outcome = app2
        .export_video_with_encoding(
            &pid2,
            &VideoExportSpec {
                output_path: export_blue_mp4.to_string_lossy().to_string(),
                width,
                height,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
            &fast_encoding(),
        )
        .expect("export blue MP4");
    assert!(export_blue_outcome.executed_ffmpeg);
    assert_eq!(export_blue_outcome.duration_ms, 7_000);
    assert!(
        probe_has_audio_stream(&export_blue_mp4),
        "exported MP4 must preserve audio stream (nested voice + BGM)"
    );

    let mp4_blue_frame = extract_mp4_frame_rgba(&export_blue_mp4, 90); // 3.0s @ 30fps
    assert!(
        is_blue_logo(center_avg_rgb(&mp4_blue_frame)),
        "expected blue logo in exported MP4 frame 90, got {:?}",
        center_avg_rgb(&mp4_blue_frame)
    );
    let (psnr_blue, ssim_blue) = compute_psnr_and_ssim(&preview_blue_img, &mp4_blue_frame);
    assert!(
        psnr_blue >= 36.0 && ssim_blue >= 0.98,
        "preview PNG vs MP4 parity failed for blue logo: PSNR={psnr_blue:.2}dB, SSIM={ssim_blue:.4}"
    );

    // 5. Undo（取り消し）で元の赤ロゴへ完全復帰し、前後場面・音位置・全体尺が 1ms も変わらない（クローズ条件3）
    app2.undo(&pid2, "gui").expect("undo nested logo swap");
    let tl_undone = app2.get_timeline(&pid2).expect("get timeline after undo");
    assert_eq!(tl_undone.total_duration_ms(), 7_000);

    let (_, before_u) = tl_undone
        .find_clip("clip_before")
        .expect("before after undo");
    let (_, after_u) = tl_undone.find_clip("clip_after").expect("after after undo");
    let (_, bgm_u) = tl_undone.find_clip("clip_bgm").expect("bgm after undo");
    assert_eq!((before_u.start_ms, before_u.duration_ms), (0, 2_000));
    assert_eq!((after_u.start_ms, after_u.duration_ms), (5_000, 2_000));
    assert_eq!((bgm_u.start_ms, bgm_u.duration_ms), (0, 7_000));

    let def_undone = tl_undone
        .compound_definitions
        .get("cmp_opening")
        .expect("compound def after undo");
    let (_, logo_undone) = def_undone.find_clip("clip_logo").expect("logo after undo");
    assert_eq!(
        fs::canonicalize(&logo_undone.source_path).expect("canonical undone logo"),
        fs::canonicalize(&red_logo_png).expect("canonical red logo"),
    );
    let (_, voice_undone) = def_undone
        .find_clip("clip_voice")
        .expect("voice after undo");
    assert_eq!(
        (voice_undone.start_ms, voice_undone.duration_ms),
        (0, 3_000)
    );

    // AudioMixPlan 上でもネスト音声の親タイムライン上の開始位置 (2000ms) と尺 (3000ms) が不変
    let mix_plan = AudioMixPlan::from_sequence(&tl_undone, AudioMixPreset::FullMix);
    let voice_plan = mix_plan
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .find(|c| c.clip_id.ends_with("clip_voice"))
        .expect("nested voice clip present in AudioMixPlan");
    assert_eq!(
        (voice_plan.start_ms, voice_plan.duration_ms),
        (2_000, 3_000)
    );

    // Undo 後のキャッシュハッシュは元の赤ロゴ状態と完全一致（即時 Ready 復帰）
    let cache_after_undo = app2
        .inspect_preview_cache(&pid2, Some("full"))
        .expect("inspect preview cache after undo");
    let hashes_after_undo: Vec<String> = cache_after_undo
        .segments
        .iter()
        .map(|s| s.hash.clone())
        .collect();
    assert_eq!(hashes_after_undo, hashes_before);
    assert_eq!(cache_after_undo.ready_count, 4);

    let preview_red_again = app2
        .render_timeline_frame(&pid2, 3_000, None)
        .expect("render preview frame after undo");
    let preview_red_again_img = decode_png_rgba(&preview_red_again.bytes);
    assert!(
        is_red_logo(center_avg_rgb(&preview_red_again_img)),
        "expected red logo after undo in preview, got {:?}",
        center_avg_rgb(&preview_red_again_img)
    );

    let export_red_mp4 = dir.path("export_red_after_undo.mp4");
    app2.export_video_with_encoding(
        &pid2,
        &VideoExportSpec {
            output_path: export_red_mp4.to_string_lossy().to_string(),
            width,
            height,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
        &fast_encoding(),
    )
    .expect("export red MP4 after undo");
    let mp4_red_frame = extract_mp4_frame_rgba(&export_red_mp4, 90);
    assert!(
        is_red_logo(center_avg_rgb(&mp4_red_frame)),
        "expected red logo in exported MP4 after undo, got {:?}",
        center_avg_rgb(&mp4_red_frame)
    );
    let (psnr_red, ssim_red) = compute_psnr_and_ssim(&preview_red_again_img, &mp4_red_frame);
    assert!(
        psnr_red >= 36.0 && ssim_red >= 0.98,
        "preview PNG vs MP4 parity failed after undo: PSNR={psnr_red:.2}dB, SSIM={ssim_red:.4}"
    );

    // 6. 展開（分解）しても元のカットに人物・場所・衣装の指定が保持される（クローズ条件4）
    let (tl_decomposed, restored_refs) = app2
        .decompose_compound_clip(&pid2, "v1", "cmp_opening", "gui")
        .expect("decompose compound clip");
    assert_eq!(restored_refs.len(), 3);
    assert!(tl_decomposed.compound_definitions.is_empty());
    assert_eq!(tl_decomposed.total_duration_ms(), 7_000);
    assert_eq!(
        tl_decomposed.clip_scene_settings_for("clip_scene_bg"),
        Some(&expected_settings)
    );
    let (_, bg_restored) = tl_decomposed
        .find_clip("clip_scene_bg")
        .expect("bg clip restored");
    assert_eq!(
        (bg_restored.start_ms, bg_restored.duration_ms),
        (2_000, 3_000)
    );
}

#[test]
fn scenario_rejects_second_level_nesting_and_self_reference() {
    let dir = TempDir::new("nesting_guard");
    let png_a = dir.path("a.png");
    let png_b = dir.path("b.png");
    write_solid_png(&png_a, 160, 90, [100, 120, 140, 255]);
    write_solid_png(&png_b, 160, 90, [160, 80, 90, 255]);

    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "NestingGuard477".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("c1", "Clip 1", &png_a, 0, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add c1");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("c2", "Clip 2", &png_b, 0, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add c2");

    app.create_compound_clip(
        &pid,
        CreateCompoundClipSpec {
            compound_id: Some("cmp_lvl1".to_string()),
            name: Some("1段目複合".to_string()),
            selections: vec![
                CompoundClipSelectionRef {
                    track_id: "v1".to_string(),
                    clip_id: "c1".to_string(),
                },
                CompoundClipSelectionRef {
                    track_id: "v2".to_string(),
                    clip_id: "c2".to_string(),
                },
            ],
        },
        "gui",
    )
    .expect("create level 1 compound");

    // 1. すでに複合クリップであるクリップを 2 段目としてネストしようとすると安全に拒否される
    let second_level_err = app
        .create_compound_clip(
            &pid,
            CreateCompoundClipSpec {
                compound_id: Some("cmp_lvl2".to_string()),
                name: Some("2段目不正".to_string()),
                selections: vec![CompoundClipSelectionRef {
                    track_id: "v1".to_string(),
                    clip_id: "cmp_lvl1".to_string(),
                }],
            },
            "gui",
        )
        .expect_err("2nd-level nesting must be rejected");
    assert!(
        second_level_err.to_string().contains("1-level"),
        "unexpected error: {second_level_err}"
    );

    // 2. 複合クリップ内部クリップの source_path を自己参照 `compound://cmp_lvl1` へ書き換えようとしても拒否される
    let self_ref_err = app
        .update_compound_nested_clip(
            &pid,
            "cmp_lvl1",
            "v1",
            "c1",
            NestedClipPatch {
                source_path: Some("compound://cmp_lvl1".to_string()),
                ..Default::default()
            },
            "gui",
        )
        .expect_err("self-referencing compound source_path must be rejected");
    assert!(
        self_ref_err.to_string().contains("1-level"),
        "unexpected error: {self_ref_err}"
    );

    // 3. 改ざんされた .sht（自己参照する compound_definitions）を開こうとしても安全に拒否される
    let sht_path = dir.path("tampered.sht");
    app.save_project_to_path(&pid, sht_path.to_str().expect("utf8 path"))
        .expect("save valid sht");
    let raw = fs::read_to_string(&sht_path).expect("read saved sht");
    let mut json: serde_json::Value = serde_json::from_str(&raw).expect("parse sht json");
    json["timeline"]["compound_definitions"]["cmp_lvl1"]["tracks"][0]["clips"][0]["source_path"] =
        serde_json::Value::String("compound://cmp_lvl1".to_string());
    fs::write(
        &sht_path,
        serde_json::to_string_pretty(&json).expect("serialize tampered json"),
    )
    .expect("write tampered sht");

    let app2 = ShitateyaApp::new();
    let open_err = app2
        .open_project_from_path(sht_path.to_str().expect("utf8 path"), "gui")
        .expect_err("tampered self-referential .sht must be rejected");
    assert!(
        open_err.to_string().contains("1-level"),
        "unexpected open error: {open_err}"
    );
}

#[test]
fn scenario_legacy_sht_without_compound_or_scene_settings_opens_cleanly() {
    let dir = TempDir::new("legacy_compat");
    let bg_png = dir.path("legacy_bg.png");
    write_solid_png(&bg_png, 320, 180, [40, 90, 130, 255]);

    let app1 = ShitateyaApp::new();
    let created = app1
        .create_project(
            "LegacyProject477".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create legacy project");
    let pid1 = created.document.id;
    app1.add_timeline_clip(
        &pid1,
        "v1",
        make_clip("legacy_clip", "旧クリップ", &bg_png, 0, 1_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add legacy clip");

    let sht_path = dir.path("legacy.sht");
    app1.save_project_to_path(&pid1, sht_path.to_str().expect("utf8 path"))
        .expect("save legacy sht");

    // 旧形式を厳密に再現するため、新設フィールドが一切含まれない JSON を確認・明示削除
    let raw = fs::read_to_string(&sht_path).expect("read legacy sht");
    assert!(!raw.contains("compound_definitions"));
    assert!(!raw.contains("clip_scene_settings"));

    let app2 = ShitateyaApp::new();
    let reopened = app2
        .open_project_from_path(sht_path.to_str().expect("utf8 path"), "gui")
        .expect("open legacy .sht without settings or compounds");
    let tl = app2
        .get_timeline(&reopened.document.id)
        .expect("get legacy timeline");
    assert!(tl.compound_definitions.is_empty());
    assert!(tl.clip_scene_settings.is_empty());
    assert_eq!(tl.total_duration_ms(), 1_500);
    assert!(tl.clip_scene_settings_for("legacy_clip").is_none());

    let frame = app2
        .render_timeline_frame(&reopened.document.id, 500, None)
        .expect("render legacy preview frame");
    assert!(!frame.bytes.is_empty());
}
