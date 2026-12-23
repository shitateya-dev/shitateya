//! 利用者シナリオ検証（Issue #1080）:
//! 縦横比変換（背景ぼかし複製および字幕の安全領域再配置）に非有限値
//! （NaN / +Infinity / -Infinity）が混入しても、正常な有限値入力に対する出力を
//! 1 ビットも変えずに、すべて安全な有限値・許容範囲内へ正規化することを検証する。

use shitateya_core::features::timeline::domain::{
    build_reframed_sequence_for_variant, ClipColorAdjustment, ClipTransform, SubtitleCue,
    SubtitlePosition, SubtitleStyle, TimelineClip, TimelineSequence, TrackKind,
    VideoAspectReframeMode, VideoVariantTargetSpec, BLUR_FILL_EXPOSURE_DELTA,
    BLUR_FILL_OVERSCAN_ZOOM, BLUR_FILL_TRACK_ID, MAX_SUBTITLE_LETTER_SPACING,
    MIN_SUBTITLE_LETTER_SPACING,
};

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

fn hash_f64(hash: &mut u64, value: f64) {
    for b in value.to_bits().to_le_bytes() {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn hash_u32(hash: &mut u64, value: u32) {
    for b in value.to_le_bytes() {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn base_sequence(zoom: f64, exposure: f64, style: SubtitleStyle) -> TimelineSequence {
    let mut seq =
        TimelineSequence::default_studio_layout("proj_reframe_1080".to_string(), 1920, 1080, 30);
    seq.tracks[0].clips.push(TimelineClip {
        id: "clip_main".to_string(),
        name: "Main 16:9".to_string(),
        source_path: "/tmp/sample.mp4".to_string(),
        start_ms: 0,
        duration_ms: 2000,
        source_in_ms: 0,
        transform: ClipTransform {
            zoom,
            ..ClipTransform::default()
        },
        adjustment: ClipColorAdjustment {
            exposure,
            ..ClipColorAdjustment::default()
        },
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
    });
    seq.tracks[2].subtitle_cues.push(SubtitleCue {
        id: "sub_main".to_string(),
        start_ms: 0,
        end_ms: 2000,
        text: "横長マスタから縦長ショート動画へ自動リフレーム書き出し".to_string(),
        style,
        karaoke: None,
    });
    seq
}

fn compute_baseline_hash() -> u64 {
    let mut hash = FNV_OFFSET;
    let source = base_sequence(
        1.25,
        0.4,
        SubtitleStyle {
            font_size: 54,
            outline_width: 3.5,
            letter_spacing: 1.2,
            offset_x: 0.12,
            offset_y: -0.04,
            position: SubtitlePosition::Bottom,
            ..SubtitleStyle::default()
        },
    );
    let variants = [
        VideoVariantTargetSpec {
            id: "shorts_9_16".to_string(),
            label: "ショート 9:16".to_string(),
            width: 1080,
            height: 1920,
            reframe_mode: VideoAspectReframeMode::BlurFill,
            output_suffix: "9x16".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "square_1_1".to_string(),
            label: "正方形 1:1".to_string(),
            width: 1080,
            height: 1080,
            reframe_mode: VideoAspectReframeMode::CoverCrop,
            output_suffix: "1x1".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "contain_9_16".to_string(),
            label: "余白維持 9:16".to_string(),
            width: 1080,
            height: 1920,
            reframe_mode: VideoAspectReframeMode::ContainLetterbox,
            output_suffix: "9x16_fit".to_string(),
            subtitle_safe_reflow: false,
        },
    ];

    for variant in &variants {
        let out = build_reframed_sequence_for_variant(&source, variant);
        hash_u32(&mut hash, out.width);
        hash_u32(&mut hash, out.height);
        if let Some(bg) = out.tracks.iter().find(|t| t.id == BLUR_FILL_TRACK_ID) {
            let clip = &bg.clips[0];
            hash_f64(&mut hash, clip.transform.zoom);
            hash_f64(&mut hash, clip.adjustment.exposure);
        }
        if let Some(sub) = out.tracks.iter().find(|t| t.kind == TrackKind::Subtitle) {
            let style = &sub.subtitle_cues[0].style;
            hash_u32(&mut hash, style.font_size);
            hash_f64(&mut hash, style.outline_width);
            hash_f64(&mut hash, style.letter_spacing);
            hash_f64(&mut hash, style.offset_x);
            hash_f64(&mut hash, style.offset_y);
        }
    }
    hash
}

#[test]
fn reframe_nan_guard_1080_scenarios() {
    let baseline = compute_baseline_hash();
    println!("BASELINE_HASH=0x{baseline:016x}");
    assert_eq!(
        baseline, 0x3493_a426_f9cf_508d,
        "normal finite baseline hash changed"
    );

    let portrait_blur = VideoVariantTargetSpec {
        id: "shorts_9_16".to_string(),
        label: "ショート 9:16".to_string(),
        width: 1080,
        height: 1920,
        reframe_mode: VideoAspectReframeMode::BlurFill,
        output_suffix: "9x16".to_string(),
        subtitle_safe_reflow: true,
    };
    let square_cover = VideoVariantTargetSpec {
        id: "square_1_1".to_string(),
        label: "正方形 1:1".to_string(),
        width: 1080,
        height: 1080,
        reframe_mode: VideoAspectReframeMode::CoverCrop,
        output_suffix: "1x1".to_string(),
        subtitle_safe_reflow: true,
    };

    // 1. BlurFill backdrop zoom & exposure non-finite / non-positive zoom cases
    let mut blur_cases = 0usize;
    let mut blur_failures = 0usize;
    for &zoom in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -2.0] {
        for &exposure in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.5] {
            let source = base_sequence(zoom, exposure, SubtitleStyle::default());
            let reframed = build_reframed_sequence_for_variant(&source, &portrait_blur);
            let bg_clip = &reframed
                .tracks
                .iter()
                .find(|t| t.id == BLUR_FILL_TRACK_ID)
                .expect("blur fill track")
                .clips[0];
            blur_cases += 1;
            let expected_exposure = if exposure.is_finite() {
                (exposure + BLUR_FILL_EXPOSURE_DELTA).clamp(-5.0, 5.0)
            } else {
                BLUR_FILL_EXPOSURE_DELTA
            };
            let ok = bg_clip.transform.zoom.is_finite()
                && bg_clip.transform.zoom == BLUR_FILL_OVERSCAN_ZOOM
                && bg_clip.adjustment.exposure.is_finite()
                && bg_clip.adjustment.exposure == expected_exposure;
            if !ok {
                blur_failures += 1;
            }
        }
    }

    // 2. Subtitle safe-margin reflow non-finite style parameters
    let mut subtitle_cases = 0usize;
    let mut subtitle_failures = 0usize;
    let non_finite_vals = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

    for &v in &non_finite_vals {
        // Portrait + Bottom
        {
            let source = base_sequence(
                1.0,
                0.0,
                SubtitleStyle {
                    font_size: 48,
                    outline_width: v,
                    letter_spacing: v,
                    offset_x: v,
                    offset_y: v,
                    position: SubtitlePosition::Bottom,
                    ..SubtitleStyle::default()
                },
            );
            let reframed = build_reframed_sequence_for_variant(&source, &portrait_blur);
            let st = &reframed
                .tracks
                .iter()
                .find(|t| t.kind == TrackKind::Subtitle)
                .expect("subtitle track")
                .subtitle_cues[0]
                .style;
            subtitle_cases += 1;
            let ok = st.outline_width == 0.0
                && st.letter_spacing == 0.0
                && st.offset_x == 0.0
                && st.offset_y == -0.05;
            if !ok {
                subtitle_failures += 1;
            }
        }

        // Portrait + Center (non-bottom branch)
        {
            let source = base_sequence(
                1.0,
                0.0,
                SubtitleStyle {
                    font_size: 48,
                    outline_width: v,
                    letter_spacing: v,
                    offset_x: v,
                    offset_y: v,
                    position: SubtitlePosition::Center,
                    ..SubtitleStyle::default()
                },
            );
            let reframed = build_reframed_sequence_for_variant(&source, &portrait_blur);
            let st = &reframed
                .tracks
                .iter()
                .find(|t| t.kind == TrackKind::Subtitle)
                .expect("subtitle track")
                .subtitle_cues[0]
                .style;
            subtitle_cases += 1;
            let ok = st.outline_width == 0.0
                && st.letter_spacing == 0.0
                && st.offset_x == 0.0
                && st.offset_y == 0.0;
            if !ok {
                subtitle_failures += 1;
            }
        }

        // Square + Bottom (non-portrait branch)
        {
            let source = base_sequence(
                1.0,
                0.0,
                SubtitleStyle {
                    font_size: 48,
                    outline_width: v,
                    letter_spacing: v,
                    offset_x: v,
                    offset_y: v,
                    position: SubtitlePosition::Bottom,
                    ..SubtitleStyle::default()
                },
            );
            let reframed = build_reframed_sequence_for_variant(&source, &square_cover);
            let st = &reframed
                .tracks
                .iter()
                .find(|t| t.kind == TrackKind::Subtitle)
                .expect("subtitle track")
                .subtitle_cues[0]
                .style;
            subtitle_cases += 1;
            let ok = st.outline_width.is_finite()
                && st.outline_width == 0.0
                && st.letter_spacing.is_finite()
                && st.letter_spacing == 0.0
                && (MIN_SUBTITLE_LETTER_SPACING..=MAX_SUBTITLE_LETTER_SPACING)
                    .contains(&st.letter_spacing)
                && st.offset_x == 0.0
                && st.offset_y == 0.0;
            if !ok {
                subtitle_failures += 1;
            }
        }
    }

    println!(
        "OBSERVED: blur={blur_failures}/{blur_cases} subtitle={subtitle_failures}/{subtitle_cases}"
    );
    assert_eq!(blur_failures, 0, "blur fill failures detected");
    assert_eq!(subtitle_failures, 0, "subtitle reflow failures detected");
}
