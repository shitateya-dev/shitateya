//! 利用者シナリオ: 書き出し計画の色調・音声・ダッキング非有限値保護（Issue #1087）。
//!
//! 非 GUI の書き出し計画生成ドメインに対し、`NaN` / `±Infinity` / 極端な有限値
//! （`f64::MAX` 加算オーバーフロー、`1e308` 加減算の `Inf - Inf`、極端なダッキング正値）を
//! 与えても、壊れた項目だけを中立の安全な既定値へ退避させ、書き出し指示に非有限トークンが
//! 一切出ず、通常の有限設定では修正前と完全一致することを検証する。

use shitateya_core::features::timeline::domain::{
    build_clip_audio_decode_filter, AudioClipPlan, AudioMixPreset, AudioTrackPlan,
    ClipAudioDspSpec, ClipColorAdjustment, ClipTransform, DuckingRule, DuckingWindow, EffectKind,
    EffectSpec, TimelineClip, TimelineRenderPlan, TimelineSequence, TrackKind, VideoExportSpec,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
}

fn contains_non_finite_token(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for needle in [b"nan".as_slice(), b"inf".as_slice()] {
        let mut start = 0;
        while let Some(pos) = lower[start..].find(std::str::from_utf8(needle).unwrap()) {
            let abs = start + pos;
            let before_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphabetic();
            let after_idx = abs + needle.len();
            let after_ok = after_idx >= bytes.len() || !bytes[after_idx].is_ascii_alphabetic();
            if before_ok && after_ok {
                return true;
            }
            start = abs + 1;
        }
    }
    false
}

fn sample_clip(id: &str, path: &str, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: path.to_string(),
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

fn sample_export_spec() -> VideoExportSpec {
    VideoExportSpec {
        output_path: "out.mp4".to_string(),
        width: 320,
        height: 180,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn base_sequence_with_media(
    adj: ClipColorAdjustment,
    pan: f64,
    volume_db: f64,
    gain_db: f64,
    clip_gain_db: f64,
    speed: f64,
    ducking_db: f64,
) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("proj-1087".to_string(), 320, 180, 24);
    let mut vclip = sample_clip("vclip", "clip.png", 0, 2_000);
    vclip.adjustment = adj;
    seq.tracks
        .iter_mut()
        .find(|t| t.id == "v1")
        .unwrap()
        .clips
        .push(vclip);

    let bgm = seq.tracks.iter_mut().find(|t| t.id == "a_bgm").unwrap();
    bgm.pan = pan;
    bgm.volume_db = volume_db;
    bgm.gain_db = gain_db;
    let mut aclip = sample_clip("aclip", "bgm.wav", 0, 2_000);
    aclip.audio_gain_db = clip_gain_db;
    if (speed - 1.0).abs() > 1e-6 || !speed.is_finite() {
        aclip.effects.push(EffectSpec {
            id: "spd".to_string(),
            kind: EffectKind::Speed,
            enabled: true,
            intensity: speed,
            color_hex: None,
            secondary: None,
        });
    }
    bgm.clips.push(aclip);

    let voice = seq.tracks.iter_mut().find(|t| t.id == "a_ambient").unwrap();
    voice
        .clips
        .push(sample_clip("v_a", "voice.wav", 500, 1_000));

    seq.ducking_rules.push(DuckingRule {
        id: "duck1".to_string(),
        trigger_track_id: "a_ambient".to_string(),
        target_track_id: "a_bgm".to_string(),
        attenuation_db: ducking_db,
        attack_ms: 100,
        release_ms: 200,
        enabled: true,
    });
    seq
}

fn sample_audio_clip_plan(speed: f64) -> AudioClipPlan {
    AudioClipPlan {
        clip_id: "c1".to_string(),
        clip_name: "c1".to_string(),
        source_path: "bgm.wav".to_string(),
        start_ms: 0,
        duration_ms: 2_000,
        source_in_ms: 0,
        speed,
        speed_ramp: None,
        effective_base_db: 0.0,
        clip_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        audio_dsp: ClipAudioDspSpec::default(),
        optional_audio_stream: false,
        start_sample_override: None,
    }
}

#[test]
fn render_plan_guards_non_finite_color_audio_and_ducking_values() {
    let mut bad_cases: Vec<(&str, usize, usize)> = Vec::new();
    let record = |cases: &mut Vec<(&str, usize, usize)>,
                  label: &'static str,
                  checked: usize,
                  failed: usize| {
        cases.push((label, checked, failed));
    };

    // 1. DuckingWindow::attenuation_db_at (pre-ramp, ramp-in, hold, ramp-out, post-ramp)
    let mut duck_checked = 0usize;
    let mut duck_failed = 0usize;
    for att in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let win = DuckingWindow {
            rule_id: "d".to_string(),
            trigger_track_id: "t".to_string(),
            start_ms: 500,
            end_ms: 1_500,
            attenuation_db: att,
            attack_ms: 100,
            release_ms: 200,
        };
        for t in [0, 400, 450, 500, 1_000, 1_500, 1_600, 1_700, 2_000] {
            duck_checked += 1;
            let got = win.attenuation_db_at(t);
            if !got.is_finite() || got != 0.0 {
                duck_failed += 1;
            }
        }
    }
    record(&mut bad_cases, "ducking_eval", duck_checked, duck_failed);

    // 2. AudioTrackPlan::effective_gain_db
    let gain_cases = [
        (f64::NAN, 0.0, 0.0),
        (0.0, f64::NAN, 0.0),
        (f64::NAN, 3.5, 3.5),
        (-2.5, f64::NAN, -2.5),
        (f64::INFINITY, 2.0, 2.0),
        (2.0, f64::NEG_INFINITY, 2.0),
        (f64::INFINITY, f64::NEG_INFINITY, 0.0),
        (f64::MAX, f64::MAX, 0.0),
        (f64::MIN, f64::MIN, 0.0),
    ];
    let mut gain_failed = 0usize;
    for (v, g, expected) in gain_cases {
        let plan = AudioTrackPlan {
            track_id: "a".to_string(),
            kind: TrackKind::AudioBgm,
            volume_db: v,
            gain_db: g,
            pan: 0.0,
            clips: Vec::new(),
            ducking_windows: Vec::new(),
            voice_cleanup: None,
        };
        let got = plan.effective_gain_db();
        if !got.is_finite() || (got - expected).abs() > 1e-12 {
            gain_failed += 1;
        }
    }
    record(
        &mut bad_cases,
        "track_gain_eval",
        gain_cases.len(),
        gain_failed,
    );

    // 3. Audio filter graph: clip_gain_db, pan, ducking volume, speed
    let mut audio_filter_checked = 0usize;
    let mut audio_filter_failed = 0usize;
    let spec = sample_export_spec();

    // clip_gain_db
    for cg in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        audio_filter_checked += 1;
        let seq = base_sequence_with_media(
            ClipColorAdjustment::default(),
            0.0,
            0.0,
            0.0,
            cg,
            1.0,
            -12.0,
        );
        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("plan builds");
        if contains_non_finite_token(&plan.filter_complex) {
            audio_filter_failed += 1;
        }
    }

    // track.pan: non-finite must neither emit NaN/Inf nor emit a bogus pan filter
    for pan in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        audio_filter_checked += 1;
        let seq = base_sequence_with_media(
            ClipColorAdjustment::default(),
            pan,
            0.0,
            0.0,
            0.0,
            1.0,
            -12.0,
        );
        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("plan builds");
        if contains_non_finite_token(&plan.filter_complex)
            || plan.filter_complex.contains("pan=stereo")
        {
            audio_filter_failed += 1;
        }
    }

    // ducking_db: non-finite -> linear gain 1.0, extreme positive 1e4 -> capped +20 dB (10.0)
    for (duck_db, expected_token) in [
        (f64::NAN, "1.0000"),
        (f64::INFINITY, "1.0000"),
        (f64::NEG_INFINITY, "1.0000"),
        (1e4, "10.0000"),
    ] {
        audio_filter_checked += 1;
        let seq = base_sequence_with_media(
            ClipColorAdjustment::default(),
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
            duck_db,
        );
        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("plan builds");
        if contains_non_finite_token(&plan.filter_complex)
            || !plan.filter_complex.contains(&format!(",{expected_token},"))
        {
            audio_filter_failed += 1;
        }
    }

    // build_clip_audio_decode_filter speed
    for spd in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        audio_filter_checked += 1;
        let out = build_clip_audio_decode_filter(&sample_audio_clip_plan(spd));
        if contains_non_finite_token(&out) || out.contains("atempo=") {
            audio_filter_failed += 1;
        }
    }
    record(
        &mut bad_cases,
        "audio_filter_graph",
        audio_filter_checked,
        audio_filter_failed,
    );

    // 4. Color filters: eq & colorbalance (all non-finite, single non-finite + valid, extreme 1e308 Inf-Inf)
    let mut color_checked = 0usize;
    let mut color_failed = 0usize;

    let all_non_finite_eq = [
        ClipColorAdjustment {
            exposure: f64::NAN,
            contrast: f64::INFINITY,
            highlights: f64::NEG_INFINITY,
            shadows: f64::NAN,
            saturation: f64::INFINITY,
            temperature: f64::NAN,
            tint: f64::NEG_INFINITY,
        },
        ClipColorAdjustment {
            exposure: f64::NAN,
            ..ClipColorAdjustment::default()
        },
        ClipColorAdjustment {
            temperature: f64::NAN,
            tint: f64::INFINITY,
            ..ClipColorAdjustment::default()
        },
    ];
    for adj in all_non_finite_eq {
        color_checked += 1;
        let seq = base_sequence_with_media(adj, 0.0, 0.0, 0.0, 0.0, 1.0, -12.0);
        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("plan builds");
        if contains_non_finite_token(&plan.filter_complex)
            || plan.filter_complex.contains("eq=")
            || plan.filter_complex.contains("colorbalance=")
        {
            color_failed += 1;
        }
    }

    // Extreme finite values that trigger Inf - Inf = NaN inside eq calculation
    let extreme_cases = [
        ClipColorAdjustment {
            exposure: 1e308,
            shadows: 1e308,
            highlights: 1e308,
            contrast: 1e308,
            saturation: 1e308,
            temperature: 1e308,
            tint: -1e308,
        },
        ClipColorAdjustment {
            exposure: -1e308,
            shadows: -1e308,
            highlights: -1e308,
            ..ClipColorAdjustment::default()
        },
    ];
    for adj in extreme_cases {
        color_checked += 1;
        let seq = base_sequence_with_media(adj, 0.0, 0.0, 0.0, 0.0, 1.0, -12.0);
        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("plan builds");
        if contains_non_finite_token(&plan.filter_complex) {
            color_failed += 1;
        }
    }

    // Mixed: non-finite exposure + valid contrast (must drop only exposure and keep contrast=1.500)
    color_checked += 1;
    let mixed_adj = ClipColorAdjustment {
        exposure: f64::NAN,
        contrast: 1.0,
        highlights: f64::INFINITY,
        shadows: f64::NEG_INFINITY,
        saturation: f64::NAN,
        temperature: f64::NAN,
        tint: 0.4,
    };
    let mixed_seq = base_sequence_with_media(mixed_adj, 0.0, 0.0, 0.0, 0.0, 1.0, -12.0);
    let mixed_plan = TimelineRenderPlan::from_sequence(&mixed_seq, &spec).expect("plan builds");
    if contains_non_finite_token(&mixed_plan.filter_complex)
        || !mixed_plan
            .filter_complex
            .contains("eq=brightness=0.000:contrast=1.500:saturation=1.000:gamma=1.000")
        || !mixed_plan
            .filter_complex
            .contains("colorbalance=rs=0.000:gs=0.100:bs=0.000")
    {
        color_failed += 1;
    }

    record(
        &mut bad_cases,
        "color_filter_graph",
        color_checked,
        color_failed,
    );

    for (label, checked, failed) in &bad_cases {
        eprintln!("ISSUE_1087_METRICS {label}: {failed}/{checked}");
    }

    // 5. Normal finite baseline hash check
    let baseline_adj = ClipColorAdjustment {
        exposure: 0.5,
        contrast: 0.25,
        highlights: -0.2,
        shadows: 0.15,
        saturation: 0.1,
        temperature: 0.3,
        tint: -0.1,
    };
    let baseline_seq = base_sequence_with_media(baseline_adj, -0.35, -3.0, 1.5, 2.0, 1.5, -12.0);
    let baseline_plan =
        TimelineRenderPlan::from_sequence(&baseline_seq, &spec).expect("baseline plan builds");

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    fnv1a_update(&mut hash, baseline_plan.filter_complex.as_bytes());
    let bgm_plan = baseline_plan
        .audio_tracks
        .iter()
        .find(|t| t.track_id == "a_bgm")
        .expect("bgm track present");
    fnv1a_update(
        &mut hash,
        &bgm_plan.effective_gain_db().to_bits().to_le_bytes(),
    );
    let dwin = &bgm_plan.ducking_windows[0];
    for t in [0, 400, 450, 500, 1_000, 1_500, 1_600, 1_700, 2_000] {
        fnv1a_update(
            &mut hash,
            &dwin.attenuation_db_at(t).to_bits().to_le_bytes(),
        );
    }
    eprintln!("ISSUE_1087_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0x55dd_bb82_2bb4_30a3,
        "normal finite baseline changed unexpectedly"
    );

    let total_failed: usize = bad_cases.iter().map(|(_, _, f)| *f).sum();
    assert_eq!(
        total_failed, 0,
        "non-finite guard failures detected: {bad_cases:?}"
    );
}
