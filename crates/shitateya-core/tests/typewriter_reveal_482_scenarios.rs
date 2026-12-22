//! 利用者シナリオ: 見出しを一文字ずつ見せる演出を、編集から書き出し映像まで同じ順と完了時点で保つ（Issue #482）。
//!
//! 正本: `docs/system/scenarios/typewriter-reveal-482.md`
//!
//! 1. 15 秒の紹介映像で見出し「春の新作」（4 文字）をタイプライター演出で配置し、
//!    1文字目・2文字目・3文字目・完了後の 4 段階で描画幅・文字画素数が単調増加し、
//!    指定時点まで未出現文字の領域が 0px・既出現文字の配置が固定されたまま、
//!    確認用静止画（Preview PNG）と実 FFmpeg MP4 抽出フレームが一致することを実証する。
//! 2. 見出し文言と文字送り完了時点を変更して `.sht` 保存→別インスタンスで再読込しても、
//!    確認再生と納品映像で表示順・完了時点・PSNR/SSIM が一致することを実証する。
//! 3. 従来の全体フェード演出がそのまま機能し、再現できない無効指定（完了時間 0ms、
//!    字幕尺超過、カラオケ演出との競合）が適用前にドメイン検証で拒否されることを実証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use image::{Rgb, RgbImage, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    resolve_typewriter_reveal_duration_ms, resolve_typewriter_visible_graphemes, AudioMixPreset,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, KaraokeMode, KaraokeSubtitleSpec,
    SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip, VideoExportSpec,
};

const BG_RGB: [u8; 3] = [0x1a, 0x2b, 0x4c];
const WIDTH: u32 = 960;
const HEIGHT: u32 = 540;
const FPS: u32 = 10;
const VIDEO_DURATION_MS: u32 = 15_000;

#[test]
fn scenario_typewriter_reveal_matches_preview_and_export_across_stages_reload_and_validation() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_typewriter_482_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create work dir");

    let bg_png = write_solid_png(&work_dir, "bg_15s.png", WIDTH, HEIGHT, BG_RGB);
    let app = ShitateyaApp::new();
    let project_id = create_15s_intro_project(&app, "春の新作・15秒紹介", &bg_png);

    // -------------------------------------------------------------------------
    // クローズ条件 1: 15 秒の紹介映像で「春の新作」が
    // 「春」→「春の」→「春の新」→「春の新作」の順に現れ、
    // 指定時点まで次の文字は 1px も描かれず、Preview PNG と実 MP4 が一致する
    // -------------------------------------------------------------------------
    let initial_cue = make_typewriter_cue("sub_headline", 2_000, 10_000, "春の新作", Some(3_000));
    app.upsert_subtitle_cue(&project_id, "sub_1", initial_cue.clone(), "gui")
        .expect("upsert typewriter cue");

    // 確認用静止画（Preview PNG）: 開始前・4 段階（各区間内＋境界直前）・完了保持・終了後
    let preview_before = render_preview(&app, &project_id, 1_500);
    let preview_s1 = render_preview(&app, &project_id, 2_500);
    let preview_s1_edge = render_preview(&app, &project_id, 2_900);
    let preview_s2 = render_preview(&app, &project_id, 3_500);
    let preview_s2_edge = render_preview(&app, &project_id, 3_900);
    let preview_s3 = render_preview(&app, &project_id, 4_500);
    let preview_s3_edge = render_preview(&app, &project_id, 4_900);
    let preview_s4 = render_preview(&app, &project_id, 5_000);
    let preview_hold = render_preview(&app, &project_id, 8_000);
    let preview_after = render_preview(&app, &project_id, 10_500);

    // 実 FFmpeg MP4 書き出しとフレーム抽出
    let mp4_path = export_mp4(&app, &project_id, &work_dir, "intro_15s_spring.mp4");
    let export_before = extract_mp4_frame(&mp4_path, 1.5);
    let export_s1 = extract_mp4_frame(&mp4_path, 2.5);
    let export_s1_edge = extract_mp4_frame(&mp4_path, 2.9);
    let export_s2 = extract_mp4_frame(&mp4_path, 3.5);
    let export_s2_edge = extract_mp4_frame(&mp4_path, 3.9);
    let export_s3 = extract_mp4_frame(&mp4_path, 4.5);
    let export_s3_edge = extract_mp4_frame(&mp4_path, 4.9);
    let export_s4 = extract_mp4_frame(&mp4_path, 5.0);
    let export_hold = extract_mp4_frame(&mp4_path, 8.0);
    let export_after = extract_mp4_frame(&mp4_path, 10.5);

    // 開始前・終了後は 0px
    assert_eq!(
        white_glyph_mask(&preview_before).count,
        0,
        "Preview 開始前は 0px"
    );
    assert_eq!(
        white_glyph_mask(&export_before).count,
        0,
        "MP4 開始前は 0px"
    );
    assert_eq!(
        white_glyph_mask(&preview_after).count,
        0,
        "Preview 終了後は 0px"
    );
    assert_eq!(white_glyph_mask(&export_after).count, 0, "MP4 終了後は 0px");

    // 完了フレーム「春の新作」から 4 文字の X 領域スロットを厳密抽出
    let slots = detect_character_x_slots(&preview_s4, 4);
    assert_eq!(
        slots.len(),
        4,
        "「春の新作」完了フレームから 4 文字の水平スロットを検出できること: {slots:?}"
    );

    // Preview PNG と MP4 の両方で 4 段階を厳密検証
    for (source_label, stages) in [
        (
            "Preview PNG",
            [
                ("stage1(2.5s:春)", &preview_s1, 1usize),
                ("stage1_edge(2.9s:春)", &preview_s1_edge, 1usize),
                ("stage2(3.5s:春の)", &preview_s2, 2usize),
                ("stage2_edge(3.9s:春の)", &preview_s2_edge, 2usize),
                ("stage3(4.5s:春の新)", &preview_s3, 3usize),
                ("stage3_edge(4.9s:春の新)", &preview_s3_edge, 3usize),
                ("stage4(5.0s:春の新作)", &preview_s4, 4usize),
                ("hold(8.0s:春の新作)", &preview_hold, 4usize),
            ],
        ),
        (
            "Export MP4",
            [
                ("stage1(2.5s:春)", &export_s1, 1usize),
                ("stage1_edge(2.9s:春)", &export_s1_edge, 1usize),
                ("stage2(3.5s:春の)", &export_s2, 2usize),
                ("stage2_edge(3.9s:春の)", &export_s2_edge, 2usize),
                ("stage3(4.5s:春の新)", &export_s3, 3usize),
                ("stage3_edge(4.9s:春の新)", &export_s3_edge, 3usize),
                ("stage4(5.0s:春の新作)", &export_s4, 4usize),
                ("hold(8.0s:春の新作)", &export_hold, 4usize),
            ],
        ),
    ] {
        let mut stage_widths = Vec::new();
        let mut stage_counts = Vec::new();
        let full_left_x = white_glyph_mask(stages[6].1).bbox.0;

        for (stage_name, img, expected_visible) in stages {
            let mask = white_glyph_mask(img);
            let slot_counts: Vec<usize> = slots
                .iter()
                .map(|&(x0, x1)| count_white_pixels_in_x_range(img, x0, x1))
                .collect();
            eprintln!(
                "[{source_label}] {stage_name}: total_px={}, width={}, bbox={:?}, slot_px={slot_counts:?}",
                mask.count,
                mask.width(),
                mask.bbox
            );

            // 既出現文字の位置は完成時と一致（中央揃えの左右ガタつき 0px〜1px 以内）
            assert!(
                mask.bbox.0.abs_diff(full_left_x) <= 2,
                "{source_label} {stage_name}: 先頭文字「春」の左端 X が完成時とずれている: stage={} full={}",
                mask.bbox.0,
                full_left_x
            );

            for (slot_idx, &px) in slot_counts.iter().enumerate() {
                if slot_idx < expected_visible {
                    assert!(
                        px >= 40,
                        "{source_label} {stage_name}: 出現済みスロット #{slot_idx} に文字画素が足りない ({px}px)"
                    );
                } else {
                    assert_eq!(
                        px, 0,
                        "{source_label} {stage_name}: 指定時点前の未出現スロット #{slot_idx} に画素が漏れている ({px}px)"
                    );
                }
            }

            if matches!(
                stage_name,
                "stage1(2.5s:春)"
                    | "stage2(3.5s:春の)"
                    | "stage3(4.5s:春の新)"
                    | "stage4(5.0s:春の新作)"
            ) {
                stage_widths.push(mask.width());
                stage_counts.push(mask.count);
            }
        }

        // 4 段階で描画幅・文字画素数が厳密に単調増加
        for i in 0..3 {
            assert!(
                stage_widths[i] < stage_widths[i + 1],
                "{source_label}: 描画幅が単調増加していない: {stage_widths:?}"
            );
            assert!(
                stage_counts[i] < stage_counts[i + 1],
                "{source_label}: 文字画素数が単調増加していない: {stage_counts:?}"
            );
        }
    }

    // Preview PNG vs Export MP4 厳密一致（各段階の IoU / 双方向一致率 / PSNR / SSIM）
    for (label, prev, exp) in [
        ("stage1(2.5s)", &preview_s1, &export_s1),
        ("stage2(3.5s)", &preview_s2, &export_s2),
        ("stage3(4.5s)", &preview_s3, &export_s3),
        ("stage4(5.0s)", &preview_s4, &export_s4),
        ("hold(8.0s)", &preview_hold, &export_hold),
    ] {
        assert_preview_export_parity(label, prev, exp);
    }

    // -------------------------------------------------------------------------
    // クローズ条件 2: 見出し文言と完了時点を変更して `.sht` 保存→別インスタンスで再読込しても、
    // 確認再生と納品映像で表示順・完了時点・PSNR/SSIM が一致する
    // -------------------------------------------------------------------------
    let updated_cue = make_typewriter_cue("sub_headline", 2_000, 10_000, "春の限定品", Some(4_000));
    app.upsert_subtitle_cue(&project_id, "sub_1", updated_cue, "gui")
        .expect("update headline to 5 chars");

    let sht_path = work_dir.join("spring_typewriter_reopened.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    // 別インスタンスで開き直す
    let reopened_app = ShitateyaApp::new();
    let reopened_id = reopened_app
        .open_project_from_path(sht_path.to_str().expect("utf8"), "gui")
        .expect("reopen .sht")
        .document
        .id;

    let restored_timeline = reopened_app
        .get_timeline(&reopened_id)
        .expect("get reopened timeline");
    let restored_cue = restored_timeline
        .tracks
        .iter()
        .flat_map(|t| t.subtitle_cues.iter())
        .find(|c| c.id == "sub_headline")
        .expect("restored headline cue");
    assert_eq!(restored_cue.text, "春の限定品");
    assert_eq!(restored_cue.style.animation, SubtitleAnimation::Typewriter);
    assert_eq!(restored_cue.style.typewriter_reveal_ms, Some(4_000));

    // 5 文字・reveal=4000ms (start=2000ms):
    // 2.0..3.0=1文字, 3.0..4.0=2文字, 4.0..5.0=3文字, 5.0..6.0=4文字, 6.0..10.0=5文字(完了)
    let reopened_prev_1 = render_preview(&reopened_app, &reopened_id, 2_500);
    let reopened_prev_3 = render_preview(&reopened_app, &reopened_id, 4_500);
    let reopened_prev_4 = render_preview(&reopened_app, &reopened_id, 5_500);
    let reopened_prev_5 = render_preview(&reopened_app, &reopened_id, 6_000);

    let reopened_mp4 = export_mp4(
        &reopened_app,
        &reopened_id,
        &work_dir,
        "intro_15s_reopened.mp4",
    );
    let reopened_exp_1 = extract_mp4_frame(&reopened_mp4, 2.5);
    let reopened_exp_3 = extract_mp4_frame(&reopened_mp4, 4.5);
    let reopened_exp_4 = extract_mp4_frame(&reopened_mp4, 5.5);
    let reopened_exp_5 = extract_mp4_frame(&reopened_mp4, 6.0);

    let slots_5 = detect_character_x_slots(&reopened_prev_5, 5);
    assert_eq!(slots_5.len(), 5, "変更後 5 文字スロットが検出できること");

    for (label, prev, exp, expected_vis) in [
        (
            "reopened_1char(2.5s)",
            &reopened_prev_1,
            &reopened_exp_1,
            1usize,
        ),
        (
            "reopened_3char(4.5s)",
            &reopened_prev_3,
            &reopened_exp_3,
            3usize,
        ),
        (
            "reopened_4char(5.5s)",
            &reopened_prev_4,
            &reopened_exp_4,
            4usize,
        ),
        (
            "reopened_5char(6.0s)",
            &reopened_prev_5,
            &reopened_exp_5,
            5usize,
        ),
    ] {
        for (src, img) in [("Preview", prev), ("MP4", exp)] {
            for (idx, &(x0, x1)) in slots_5.iter().enumerate() {
                let px = count_white_pixels_in_x_range(img, x0, x1);
                if idx < expected_vis {
                    assert!(px >= 40, "{label} {src}: slot #{idx} missing ({px}px)");
                } else {
                    assert_eq!(px, 0, "{label} {src}: slot #{idx} leaked ({px}px)");
                }
            }
        }
        assert_preview_export_parity(label, prev, exp);
    }

    // -------------------------------------------------------------------------
    // クローズ条件 3: 従来の全体フェード演出がそのまま使え、
    // 再現できない無効指定は適用前にドメイン検証で明確に判別・拒否される
    // -------------------------------------------------------------------------
    // 3a. 無効指定 1: 完了時間 0ms は適用前に拒否される
    let zero_reveal = make_typewriter_cue("sub_headline", 2_000, 10_000, "春の限定品", Some(0));
    let err_zero = reopened_app
        .upsert_subtitle_cue(&reopened_id, "sub_1", zero_reveal, "gui")
        .expect_err("typewriter_reveal_ms == 0 must be rejected");
    assert!(
        err_zero.to_string().contains("1ms 以上"),
        "0ms 拒否理由が明確であること: {err_zero}"
    );

    // 3b. 無効指定 2: 字幕尺（8000ms）を超える完了時間（9500ms）は適用前に拒否される
    let over_reveal = make_typewriter_cue("sub_headline", 2_000, 10_000, "春の限定品", Some(9_500));
    let err_over = reopened_app
        .upsert_subtitle_cue(&reopened_id, "sub_1", over_reveal, "gui")
        .expect_err("typewriter_reveal_ms > cue_duration_ms must be rejected");
    assert!(
        err_over.to_string().contains("表示時間"),
        "字幕尺超過の拒否理由が明確であること: {err_over}"
    );

    // 3c. 無効指定 3: カラオケアニメーションとの競合は適用前に拒否される
    let mut conflicting_karaoke =
        make_typewriter_cue("sub_headline", 2_000, 10_000, "春の限定品", Some(3_000));
    conflicting_karaoke.karaoke = Some(KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Word,
        ..KaraokeSubtitleSpec::default()
    });
    let err_karaoke = reopened_app
        .upsert_subtitle_cue(&reopened_id, "sub_1", conflicting_karaoke, "gui")
        .expect_err("typewriter + active karaoke must be rejected");
    assert!(
        err_karaoke.to_string().contains("カラオケ"),
        "カラオケ競合の拒否理由が明確であること: {err_karaoke}"
    );

    // 無効指定が拒否された後も、既存の有効な字幕キューは壊れていない
    let after_reject = reopened_app
        .get_timeline(&reopened_id)
        .expect("timeline intact")
        .tracks
        .into_iter()
        .flat_map(|t| t.subtitle_cues.into_iter())
        .find(|c| c.id == "sub_headline")
        .expect("existing cue intact");
    assert_eq!(after_reject.style.typewriter_reveal_ms, Some(4_000));

    // 3d. 後方互換: typewriter_reveal_ms を省略した旧形式 JSON の読込と既定完了時間（60%）
    let legacy_json = r##"{
        "id": "legacy_cue",
        "start_ms": 0,
        "end_ms": 5000,
        "text": "春の新作",
        "style": {
            "font_family": "Sans",
            "font_size": 48,
            "color_hex": "#ffffff",
            "outline_color_hex": "#000000",
            "outline_width": 2.0,
            "background_hex": "#000000",
            "background_opacity": 0.45,
            "position": "bottom",
            "offset_x": 0.0,
            "offset_y": 0.0,
            "animation": "fade"
        }
    }"##;
    let legacy_cue: SubtitleCue =
        serde_json::from_str(legacy_json).expect("deserialize legacy cue");
    assert_eq!(legacy_cue.style.animation, SubtitleAnimation::Fade);
    assert_eq!(legacy_cue.style.typewriter_reveal_ms, None);
    assert_eq!(resolve_typewriter_reveal_duration_ms(5_000, None), 3_000);
    assert_eq!(
        resolve_typewriter_visible_graphemes("春の新作", 0, 5_000, None),
        1
    );
    assert_eq!(
        resolve_typewriter_visible_graphemes("春の新作", 3_000, 5_000, None),
        4
    );

    // 3e. 従来の全体フェード演出（Fade）が従来どおり機能し、Preview と MP4 で一致する
    let fade_cue = SubtitleCue {
        id: "sub_headline".to_string(),
        start_ms: 2_000,
        end_ms: 6_000,
        text: "春の新作".to_string(),
        style: SubtitleStyle {
            font_family: "Sans".to_string(),
            font_size: 96,
            font_weight: 700,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 0.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.0,
            position: SubtitlePosition::Center,
            offset_x: 0.0,
            offset_y: 0.0,
            letter_spacing: 0.0,
            animation: SubtitleAnimation::Fade,
            typewriter_reveal_ms: None,
        },
        karaoke: None,
    };
    reopened_app
        .upsert_subtitle_cue(&reopened_id, "sub_1", fade_cue, "gui")
        .expect("switch back to fade");

    let fade_prev_in = render_preview(&reopened_app, &reopened_id, 2_100);
    let fade_prev_mid = render_preview(&reopened_app, &reopened_id, 4_000);
    let fade_mp4 = export_mp4(&reopened_app, &reopened_id, &work_dir, "intro_fade.mp4");
    let fade_exp_in = extract_mp4_frame(&fade_mp4, 2.1);
    let fade_exp_mid = extract_mp4_frame(&fade_mp4, 4.0);

    // 全体フェード時は出始め（2.1s）で全 4 文字が同時に薄く表示され、中盤（4.0s）より暗い
    let fade_slots = detect_character_x_slots(&fade_prev_mid, 4);
    assert_eq!(fade_slots.len(), 4);
    let fade_in_mask = white_glyph_mask(&fade_prev_mid);
    let luma_in_prev = mean_luma_in_mask(&fade_prev_in, &fade_in_mask);
    let luma_in_exp = mean_luma_in_mask(&fade_exp_in, &fade_in_mask);
    let luma_mid_prev = mean_luma_in_mask(&fade_prev_mid, &fade_in_mask);
    assert!(
        luma_in_prev + 35.0 < luma_mid_prev,
        "フェード出始めが中盤より薄く表示されること: in={luma_in_prev:.1} mid={luma_mid_prev:.1}"
    );
    assert!(
        (luma_in_prev - luma_in_exp).abs() < 25.0,
        "フェード出始めの薄さが Preview と MP4 で一致すること: prev={luma_in_prev:.1} exp={luma_in_exp:.1}"
    );
    assert_preview_export_parity("fade_mid(4.0s)", &fade_prev_mid, &fade_exp_mid);

    // 全体フェードの出始め（2.1s）では 4 文字すべてが同時に（1文字目だけでなく4文字目にも）描かれている
    for (idx, &(x0, x1)) in fade_slots.iter().enumerate() {
        let non_bg_px = count_non_bg_pixels_in_x_range(&fade_prev_in, x0, x1);
        assert!(
            non_bg_px >= 40,
            "全体フェードでは出始めから全文字が同時に表示されること: slot #{idx} has {non_bg_px}px"
        );
    }

    let _ = fs::remove_dir_all(&work_dir);
}

fn make_typewriter_cue(
    id: &str,
    start_ms: u32,
    end_ms: u32,
    text: &str,
    reveal_ms: Option<u32>,
) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms,
        end_ms,
        text: text.to_string(),
        style: SubtitleStyle {
            font_family: "Sans".to_string(),
            font_size: 96,
            font_weight: 700,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 0.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.0,
            position: SubtitlePosition::Center,
            offset_x: 0.0,
            offset_y: 0.0,
            letter_spacing: 4.0,
            animation: SubtitleAnimation::Typewriter,
            typewriter_reveal_ms: reveal_ms,
        },
        karaoke: None,
    }
}

fn write_solid_png(dir: &Path, name: &str, w: u32, h: u32, rgb: [u8; 3]) -> PathBuf {
    let path = dir.join(name);
    let img = RgbImage::from_pixel(w, h, Rgb(rgb));
    img.save(&path).expect("save solid png");
    path
}

fn create_15s_intro_project(app: &ShitateyaApp, name: &str, bg_png: &Path) -> String {
    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width: WIDTH,
                height: HEIGHT,
                fps: FPS,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg_clip".to_string(),
            name: "背景15秒".to_string(),
            source_path: bg_png.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: VIDEO_DURATION_MS,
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
            muted: true,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add background clip");
    pid
}

fn render_preview(app: &ShitateyaApp, project_id: &str, time_ms: u32) -> RgbaImage {
    let rendered = app
        .render_timeline_frame(project_id, time_ms, None)
        .expect("render preview frame");
    image::load_from_memory(&rendered.bytes)
        .expect("decode preview png")
        .to_rgba8()
}

fn export_mp4(app: &ShitateyaApp, project_id: &str, dir: &Path, filename: &str) -> PathBuf {
    let out = dir.join(filename);
    let outcome = app
        .export_video(
            project_id,
            &VideoExportSpec {
                output_path: out.to_string_lossy().to_string(),
                width: WIDTH,
                height: HEIGHT,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg && outcome.subtitles_burned_in);
    out
}

fn extract_mp4_frame(mp4: &Path, time_sec: f64) -> RgbaImage {
    let png = mp4.with_extension(format!("frame_{:.3}.png", time_sec));
    let output = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            mp4.to_str().expect("utf8"),
            "-frames:v",
            "1",
            "-vf",
            &format!("scale={WIDTH}:{HEIGHT}"),
            png.to_str().expect("utf8"),
        ])
        .output()
        .expect("run ffmpeg frame extraction");
    assert!(
        output.status.success(),
        "ffmpeg frame extraction failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::open(&png).expect("open extracted frame").to_rgba8()
}

struct GlyphMask {
    count: usize,
    bbox: (u32, u32, u32, u32),
    bits: Vec<bool>,
    w: u32,
    h: u32,
}

impl GlyphMask {
    fn width(&self) -> u32 {
        if self.count == 0 {
            0
        } else {
            self.bbox.2 - self.bbox.0 + 1
        }
    }
}

fn is_white_glyph_pixel(px: [u8; 4]) -> bool {
    px[0] >= 180 && px[1] >= 180 && px[2] >= 180
}

fn is_non_bg_pixel(px: [u8; 4]) -> bool {
    px[0].abs_diff(BG_RGB[0]) > 20
        || px[1].abs_diff(BG_RGB[1]) > 20
        || px[2].abs_diff(BG_RGB[2]) > 20
}

fn white_glyph_mask(img: &RgbaImage) -> GlyphMask {
    let (w, h) = img.dimensions();
    let mut bits = vec![false; (w * h) as usize];
    let mut count = 0usize;
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    for y in 0..h {
        for x in 0..w {
            if is_white_glyph_pixel(img.get_pixel(x, y).0) {
                bits[(y * w + x) as usize] = true;
                count += 1;
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    let bbox = if count == 0 {
        (0, 0, 0, 0)
    } else {
        (min_x, min_y, max_x, max_y)
    };
    GlyphMask {
        count,
        bbox,
        bits,
        w,
        h,
    }
}

/// Segments the completed text's white glyph columns into `expected_chars` character X-ranges.
fn detect_character_x_slots(img: &RgbaImage, expected_chars: usize) -> Vec<(u32, u32)> {
    let (w, h) = img.dimensions();
    let mut col_counts = vec![0usize; w as usize];
    for x in 0..w {
        for y in 0..h {
            if is_white_glyph_pixel(img.get_pixel(x, y).0) {
                col_counts[x as usize] += 1;
            }
        }
    }

    // Collect contiguous non-empty horizontal runs
    let mut runs: Vec<(u32, u32)> = Vec::new();
    let mut start: Option<u32> = None;
    for (x, &cnt) in col_counts.iter().enumerate() {
        if cnt > 0 {
            if start.is_none() {
                start = Some(x as u32);
            }
        } else if let Some(s) = start.take() {
            runs.push((s, (x as u32) - 1));
        }
    }
    if let Some(s) = start {
        runs.push((s, w - 1));
    }

    // Merge narrow intra-character gaps (e.g. inside kanji strokes like 新 or 作) until `expected_chars` remain.
    while runs.len() > expected_chars {
        let mut smallest_gap_idx = 0usize;
        let mut smallest_gap = u32::MAX;
        for i in 0..(runs.len() - 1) {
            let gap = runs[i + 1].0.saturating_sub(runs[i].1);
            if gap < smallest_gap {
                smallest_gap = gap;
                smallest_gap_idx = i;
            }
        }
        let merged = (runs[smallest_gap_idx].0, runs[smallest_gap_idx + 1].1);
        runs[smallest_gap_idx] = merged;
        runs.remove(smallest_gap_idx + 1);
    }
    runs
}

fn count_white_pixels_in_x_range(img: &RgbaImage, x0: u32, x1: u32) -> usize {
    let mut count = 0usize;
    for y in 0..img.height() {
        for x in x0..=x1.min(img.width() - 1) {
            if is_white_glyph_pixel(img.get_pixel(x, y).0) {
                count += 1;
            }
        }
    }
    count
}

fn count_non_bg_pixels_in_x_range(img: &RgbaImage, x0: u32, x1: u32) -> usize {
    let mut count = 0usize;
    for y in 0..img.height() {
        for x in x0..=x1.min(img.width() - 1) {
            if is_non_bg_pixel(img.get_pixel(x, y).0) {
                count += 1;
            }
        }
    }
    count
}

fn mean_luma_in_mask(img: &RgbaImage, mask: &GlyphMask) -> f64 {
    let mut sum = 0.0;
    let mut n = 0usize;
    for y in 0..mask.h {
        for x in 0..mask.w {
            if mask.bits[(y * mask.w + x) as usize] {
                let p = img.get_pixel(x, y).0;
                sum +=
                    0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2]);
                n += 1;
            }
        }
    }
    if n == 0 {
        0.0
    } else {
        sum / (n as f64)
    }
}

fn near_coverage(src: &GlyphMask, dst: &GlyphMask, radius: i32) -> f64 {
    if src.count == 0 {
        return if dst.count == 0 { 1.0 } else { 0.0 };
    }
    let mut matched = 0usize;
    let w = src.w as i32;
    let h = src.h as i32;
    for y in 0..h {
        for x in 0..w {
            if !src.bits[(y * w + x) as usize] {
                continue;
            }
            let mut found = false;
            'search: for dy in -radius..=radius {
                let ny = y + dy;
                if ny < 0 || ny >= h {
                    continue;
                }
                for dx in -radius..=radius {
                    let nx = x + dx;
                    if nx >= 0 && nx < w && dst.bits[(ny * w + nx) as usize] {
                        found = true;
                        break 'search;
                    }
                }
            }
            if found {
                matched += 1;
            }
        }
    }
    (matched as f64) / (src.count as f64)
}

fn compute_psnr_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let n = f64::from(w * h);
    let mut mse_sum = 0.0_f64;
    let mut sum_a = 0.0_f64;
    let mut sum_b = 0.0_f64;
    let mut sum_a2 = 0.0_f64;
    let mut sum_b2 = 0.0_f64;
    let mut sum_ab = 0.0_f64;

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let diff = f64::from(pa.0[c]) - f64::from(pb.0[c]);
            mse_sum += diff * diff;
        }
        let la =
            0.2126 * f64::from(pa.0[0]) + 0.7152 * f64::from(pa.0[1]) + 0.0722 * f64::from(pa.0[2]);
        let lb =
            0.2126 * f64::from(pb.0[0]) + 0.7152 * f64::from(pb.0[1]) + 0.0722 * f64::from(pb.0[2]);
        sum_a += la;
        sum_b += lb;
        sum_a2 += la * la;
        sum_b2 += lb * lb;
        sum_ab += la * lb;
    }

    let mse = mse_sum / (n * 3.0);
    let psnr = if mse <= 1e-9 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    };

    let mean_a = sum_a / n;
    let mean_b = sum_b / n;
    let var_a = (sum_a2 / n - mean_a * mean_a).max(0.0);
    let var_b = (sum_b2 / n - mean_b * mean_b).max(0.0);
    let cov_ab = sum_ab / n - mean_a * mean_b;
    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let ssim = ((2.0 * mean_a * mean_b + c1) * (2.0 * cov_ab + c2))
        / ((mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2));
    (psnr, ssim)
}

fn assert_preview_export_parity(label: &str, preview: &RgbaImage, export: &RgbaImage) {
    let m_prev = white_glyph_mask(preview);
    let m_exp = white_glyph_mask(export);
    let cov_p2e = near_coverage(&m_prev, &m_exp, 2);
    let cov_e2p = near_coverage(&m_exp, &m_prev, 2);
    let (psnr, ssim) = compute_psnr_ssim(preview, export);
    eprintln!(
        "[PARITY] {label}: cov_p2e={cov_p2e:.4}, cov_e2p={cov_e2p:.4}, PSNR={psnr:.2}dB, SSIM={ssim:.4}"
    );
    assert!(
        cov_p2e >= 0.94 && cov_e2p >= 0.94,
        "{label}: Preview と MP4 の文字画素一致率が不足: p2e={cov_p2e:.4} e2p={cov_e2p:.4}"
    );
    assert!(
        psnr >= 30.0 && ssim >= 0.98,
        "{label}: Preview と MP4 の PSNR/SSIM が基準未満: PSNR={psnr:.2}dB SSIM={ssim:.4}"
    );
}
