//! 利用者シナリオ統合テスト: タイムライン EDL（CMX 3600）・FCPXML 1.11 往復書き出し＆読み込み（Issue #1222）。
//!
//! 外部クレート・超越関数に依存しない決定的な検証。

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    export_timeline_to_edl, export_timeline_to_fcpxml, format_timecode_for_frame,
    import_edl_to_timeline, import_fcpxml_to_timeline, parse_timecode_to_frame,
    ClipColorAdjustment, ClipTransform, EffectKind, EffectSpec, InterchangeExportOptions,
    InterchangeImportOptions, RationalFps, SpeedRampSegment, SpeedRampSpec, TimecodeDisplayMode,
    TimelineClip, TimelineInterchangeFormat, TimelineMarker, TimelineMarkerKind, TimelineSequence,
    TimelineTrack, TrackKind, TransitionKind, TransitionSpec, MAX_INTERCHANGE_BYTES, MAX_XML_DEPTH,
};

fn build_frame_clip(
    id: &str,
    name: &str,
    source_path: &str,
    start_frame: u64,
    duration_frames: u64,
    source_in_frame: u64,
    rate: RationalFps,
) -> TimelineClip {
    let mut clip = TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string(),
        start_ms: 0,
        duration_ms: 1,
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
        start_frame: Some(start_frame),
        duration_frames: Some(duration_frames),
        source_in_frame: Some(source_in_frame),
    };
    clip.sync_ms_from_frames_rational(rate);
    clip
}

fn empty_track(id: &str, name: &str, kind: TrackKind) -> TimelineTrack {
    TimelineTrack {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        muted: false,
        solo: false,
        visible: true,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        clips: Vec::new(),
        subtitle_cues: Vec::new(),
        default_fit_mode: None,
        default_subtitle_style: None,
    }
}

fn build_rich_sequence(rate: RationalFps, drop_frame: bool) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("orig_proj".to_string(), 1920, 1080, 24);
    seq.set_rational_fps(rate, drop_frame).expect("set fps");
    seq.tracks.clear();

    let mut v1 = empty_track("v1", "Video 1 (Main)", TrackKind::Video);
    let mut c1 = build_frame_clip(
        "clip_v1_1",
        "冒頭カット | A&B <1>",
        "/media/素材 フォルダ/cut01 & A.mp4",
        24,
        120,
        48,
        rate,
    );
    c1.transition_in = Some(TransitionSpec {
        kind: TransitionKind::Fade,
        duration_ms: 500,
    });
    let mut c2 = build_frame_clip(
        "clip_v1_2",
        "本編\"加速\" 'C'",
        "/media/素材 フォルダ/cut02%20test.mp4",
        144,
        96,
        12,
        rate,
    );
    c2.transition_in = Some(TransitionSpec {
        kind: TransitionKind::CrossDissolve,
        duration_ms: 750,
    });
    c2.effects.push(EffectSpec {
        id: "fx_spd_1".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: 2.0,
        color_hex: None,
        secondary: None,
    });
    v1.clips.push(c1);
    v1.clips.push(c2);

    let mut v2 = empty_track("v2", "Video 2 (Overlay)", TrackKind::Video);
    let mut c3 = build_frame_clip(
        "clip_v2_1",
        "テロップ帯 | Overlay",
        "/media/overlay/title.png",
        60,
        72,
        10,
        rate,
    );
    c3.transition_in = Some(TransitionSpec {
        kind: TransitionKind::Slide,
        duration_ms: 400,
    });
    c3.effects.push(EffectSpec {
        id: "fx_spd_2".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: 0.5,
        color_hex: None,
        secondary: None,
    });
    v2.clips.push(c3);

    let mut a_bgm = empty_track("a_bgm", "BGM (Music)", TrackKind::AudioBgm);
    let mut ca1 = build_frame_clip(
        "clip_a1",
        "BGM Theme",
        "/media/audio/bgm theme.wav",
        0,
        240,
        24,
        rate,
    );
    ca1.transition_in = Some(TransitionSpec {
        kind: TransitionKind::DipToBlack,
        duration_ms: 600,
    });
    a_bgm.clips.push(ca1);

    let mut a_sfx = empty_track("a_sfx", "SFX Track", TrackKind::AudioSfx);
    a_sfx.clips.push(build_frame_clip(
        "clip_a2",
        "効果音 | Whoosh",
        "/media/audio/whoosh.wav",
        120,
        36,
        0,
        rate,
    ));

    seq.tracks.push(v1);
    seq.tracks.push(v2);
    seq.tracks.push(a_bgm);
    seq.tracks.push(a_sfx);

    seq.markers.push(TimelineMarker {
        id: "mk_1".to_string(),
        time_ms: 1_234,
        label: "転換点 | A&B <check> \"ok\" '1'".to_string(),
        color_hex: "#f59e0b".to_string(),
        kind: TimelineMarkerKind::Beat,
        beat_in_bar: Some(1),
        bar_number: Some(2),
    });
    seq.markers.push(TimelineMarker {
        id: "mk_2".to_string(),
        time_ms: 4_500,
        label: "確認メモ".to_string(),
        color_hex: "#ef4444".to_string(),
        kind: TimelineMarkerKind::Section,
        beat_in_bar: None,
        bar_number: None,
    });
    seq
}

#[test]
fn s1_edl_multitrack_roundtrip_is_lossless_and_deterministic() {
    for (rate, df, start_tc) in [
        (RationalFps::FPS_23_976, false, 0u64),
        (RationalFps::FPS_29_97, true, 107_892u64), // 01;00;00;00 at 29.97 DF
    ] {
        let orig = build_rich_sequence(rate, df);
        let export_opts = InterchangeExportOptions {
            title: Some("往復テスト EDL".to_string()),
            include_audio: true,
            include_markers: true,
            start_timecode_frame: start_tc,
        };
        let exported = export_timeline_to_edl(&orig, &export_opts).expect("export edl");
        assert!(exported.content.contains("TITLE: 往復テスト EDL"));
        assert!(exported.content.contains(if df {
            "FCM: DROP FRAME"
        } else {
            "FCM: NON-DROP FRAME"
        }));
        assert!(exported.content.contains("001  "));
        assert!(exported.content.contains("* FROM CLIP NAME:"));
        assert!(exported.content.contains("* SOURCE FILE:"));
        assert!(exported.content.contains("* COMMENT:"));
        assert!(exported.content.contains("M2   "));
        assert!(exported.content.contains("D    "));
        // Fractional-rate M2 speed check (23.976 * 2.0 = 47.952, 29.97 * 2.0 = 59.940)
        if rate == RationalFps::FPS_23_976 {
            assert!(exported.content.contains("47.952"));
        } else {
            assert!(exported.content.contains("59.940"));
        }

        let imported = import_edl_to_timeline(
            &exported.content,
            "dest_proj",
            1920,
            1080,
            &InterchangeImportOptions {
                replace_existing: true,
                ..Default::default()
            },
        )
        .expect("import edl");

        assert_eq!(imported.sequence.rational_fps(), rate);
        assert_eq!(imported.sequence.drop_frame_timecode, df);
        assert_eq!(imported.sequence.tracks.len(), orig.tracks.len());
        assert_eq!(imported.summary.video_track_count, 2);
        assert_eq!(imported.summary.audio_track_count, 2);
        assert_eq!(imported.summary.clip_count, 5);
        assert_eq!(imported.summary.marker_count, 2);
        assert_eq!(imported.summary.transition_count, 4);
        assert_eq!(imported.summary.speed_modified_count, 2);

        for (ot, it) in orig.tracks.iter().zip(imported.sequence.tracks.iter()) {
            assert_eq!(it.id, ot.id);
            assert_eq!(it.name, ot.name);
            assert_eq!(it.kind, ot.kind);
            assert_eq!(it.clips.len(), ot.clips.len());
            for (oc, ic) in ot.clips.iter().zip(it.clips.iter()) {
                assert_eq!(ic.id, oc.id);
                assert_eq!(ic.name, oc.name);
                assert_eq!(ic.source_path, oc.source_path);
                assert_eq!(ic.start_frame, oc.start_frame);
                assert_eq!(ic.duration_frames, oc.duration_frames);
                assert_eq!(ic.source_in_frame, oc.source_in_frame);
                assert_eq!(ic.start_ms, oc.start_ms);
                assert_eq!(ic.duration_ms, oc.duration_ms);
                assert_eq!(ic.source_in_ms, oc.source_in_ms);
                assert_eq!(ic.transition_in, oc.transition_in);
                assert!((ic.effective_speed() - oc.effective_speed()).abs() < 1e-6);
            }
        }
        assert_eq!(imported.sequence.markers, orig.markers);

        // Deterministic re-export equals first export verbatim
        let re_exported =
            export_timeline_to_edl(&imported.sequence, &export_opts).expect("re-export");
        assert_eq!(re_exported.content, exported.content);
    }
}

#[test]
fn s2_fcpxml_multitrack_timemap_and_parent_offset_roundtrip() {
    let rate = RationalFps::FPS_23_976;
    let mut orig = build_rich_sequence(rate, false);
    // Attach multi-segment variable speed ramp to clip_v1_2 (takes priority over EffectKind::Speed)
    orig.speed_ramps.push(SpeedRampSpec::new(
        "clip_v1_2",
        vec![
            SpeedRampSegment {
                start_ms: 0,
                end_ms: 1_500,
                speed: 2.0,
            },
            SpeedRampSegment {
                start_ms: 1_500,
                end_ms: 4_004,
                speed: 0.5,
            },
        ],
    ));

    let export_opts = InterchangeExportOptions {
        title: Some("往復テスト & <FCPXML>".to_string()),
        include_audio: true,
        include_markers: true,
        start_timecode_frame: 0,
    };
    let exported = export_timeline_to_fcpxml(&orig, &export_opts).expect("export fcpxml");
    assert!(exported.content.contains("<fcpxml version=\"1.11\">"));
    assert!(!exported.content.contains("<!DOCTYPE"));
    assert!(exported.content.contains("<resources>"));
    assert!(exported.content.contains("<format "));
    assert!(exported.content.contains("<asset "));
    assert!(exported.content.contains("<spine>"));
    assert!(exported.content.contains("<timeMap>"));
    assert!(exported.content.contains("<transition "));
    assert!(exported.content.contains("<marker "));
    assert!(exported.content.contains("lane=\"1\""));
    assert!(exported.content.contains("lane=\"-1\""));
    assert!(exported.content.contains("lane=\"-2\""));

    let imported = import_fcpxml_to_timeline(
        &exported.content,
        "dest_proj",
        1920,
        1080,
        &InterchangeImportOptions {
            replace_existing: true,
            ..Default::default()
        },
    )
    .expect("import fcpxml");

    assert_eq!(imported.sequence.rational_fps(), rate);
    assert_eq!(imported.sequence.tracks.len(), orig.tracks.len());
    assert_eq!(imported.sequence.markers, orig.markers);
    assert_eq!(imported.sequence.speed_ramps.len(), 1);
    let orig_ramp = orig.speed_ramp_for_clip("clip_v1_2").expect("orig ramp");
    let imp_ramp = imported
        .sequence
        .speed_ramp_for_clip("clip_v1_2")
        .expect("imp ramp");
    assert_eq!(imp_ramp.segments.len(), orig_ramp.segments.len());
    for (os, is) in orig_ramp.segments.iter().zip(imp_ramp.segments.iter()) {
        assert_eq!(is.start_ms, os.start_ms);
        assert_eq!(is.end_ms, os.end_ms);
        assert!((is.speed - os.speed).abs() < 1e-4);
    }

    for (ot, it) in orig.tracks.iter().zip(imported.sequence.tracks.iter()) {
        assert_eq!(it.id, ot.id);
        assert_eq!(it.kind, ot.kind);
        for (oc, ic) in ot.clips.iter().zip(it.clips.iter()) {
            assert_eq!(ic.id, oc.id);
            assert_eq!(ic.name, oc.name);
            assert_eq!(ic.source_path, oc.source_path);
            assert_eq!(ic.start_frame, oc.start_frame);
            assert_eq!(ic.duration_frames, oc.duration_frames);
            assert_eq!(ic.source_in_frame, oc.source_in_frame);
            assert_eq!(ic.start_ms, oc.start_ms);
            assert_eq!(ic.duration_ms, oc.duration_ms);
            assert_eq!(ic.source_in_ms, oc.source_in_ms);
            assert_eq!(ic.transition_in, oc.transition_in);
            if oc.id != "clip_v1_2" {
                assert!((ic.effective_speed() - oc.effective_speed()).abs() < 1e-4);
            }
        }
    }
}

#[test]
fn s3_all_standard_framerates_df_ndf_and_external_minimal_imports() {
    let cases = [
        (RationalFps::FPS_23_976, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_24, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_25, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_29_97, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_29_97, TimecodeDisplayMode::DropFrame),
        (RationalFps::FPS_30, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_50, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_59_94, TimecodeDisplayMode::NonDropFrame),
        (RationalFps::FPS_59_94, TimecodeDisplayMode::DropFrame),
        (RationalFps::FPS_60, TimecodeDisplayMode::NonDropFrame),
    ];
    for (rate, mode) in cases {
        for frame in [0u64, 1, 29, 1_799, 1_800, 17_981, 17_982, 107_892, 120_345] {
            let tc = format_timecode_for_frame(frame, rate, mode);
            let parsed = parse_timecode_to_frame(&tc, rate, mode).expect("roundtrip tc");
            assert_eq!(parsed, frame, "mismatch for {rate:?} {mode:?} tc={tc}");
        }
    }
    // Verify exact 29.97 DF and 59.94 DF minute-boundary jumps
    assert_eq!(
        format_timecode_for_frame(
            1_799,
            RationalFps::FPS_29_97,
            TimecodeDisplayMode::DropFrame
        ),
        "00;00;59;29"
    );
    assert_eq!(
        format_timecode_for_frame(
            1_800,
            RationalFps::FPS_29_97,
            TimecodeDisplayMode::DropFrame
        ),
        "00;01;00;02"
    );
    assert_eq!(
        format_timecode_for_frame(
            17_982,
            RationalFps::FPS_29_97,
            TimecodeDisplayMode::DropFrame
        ),
        "00;10;00;00"
    );
    assert_eq!(
        format_timecode_for_frame(
            3_599,
            RationalFps::FPS_59_94,
            TimecodeDisplayMode::DropFrame
        ),
        "00;00;59;59"
    );
    assert_eq!(
        format_timecode_for_frame(
            3_600,
            RationalFps::FPS_59_94,
            TimecodeDisplayMode::DropFrame
        ),
        "00;01;00;04"
    );

    // External plain CMX 3600 EDL with BL fade-in dissolve, M2 speed, and duplicate LOC markers
    let ext_edl = "\
TITLE: External Resolve Cut
FCM: NON-DROP FRAME
001  BL       V     C        00:00:00:00 00:00:00:00 00:00:00:00 00:00:00:00
002  AX       V     D    012 00:00:02:00 00:00:06:00 00:00:00:00 00:00:02:00
M2   AX       048.0                00:00:02:00
* FROM CLIP NAME: Opening Shot
* SOURCE FILE: /resolve/opening.mov
* LOC: 00:00:01:00 RED Cut point 1
* LOC: 00:00:01:00 YELLOW Note 2
";
    let edl_imp = import_edl_to_timeline(
        ext_edl,
        "ext_edl",
        1920,
        1080,
        &InterchangeImportOptions {
            replace_existing: true,
            fallback_fps: Some(RationalFps::FPS_24),
            drop_frame: Some(false),
        },
    )
    .expect("import external edl");
    assert_eq!(edl_imp.summary.clip_count, 1);
    let c = &edl_imp.sequence.tracks[0].clips[0];
    assert_eq!(
        c.transition_in.as_ref().unwrap().kind,
        TransitionKind::DipToBlack
    );
    assert!((c.effective_speed() - 2.0).abs() < 1e-6);
    assert_eq!(edl_imp.sequence.markers.len(), 2);
    assert_ne!(
        edl_imp.sequence.markers[0].id,
        edl_imp.sequence.markers[1].id
    );

    // External FCPXML 1.11 with non-zero parent start != parent offset + connected clip
    let ext_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<fcpxml version="1.11">
  <resources>
    <format id="r1" name="FFVideoFormat1080p24" frameDuration="1/24s" width="1920" height="1080"/>
    <asset id="r2" name="base.mov" src="file:///clips/base%20video.mov" hasVideo="1" hasAudio="1" format="r1"/>
    <asset id="r3" name="sfx.wav" src="file:///clips/sfx.wav" hasVideo="0" hasAudio="1" format="r1"/>
  </resources>
  <library>
    <event name="Ext">
      <project name="ExtProj">
        <sequence format="r1" duration="10s" tcStart="0s" tcFormat="NDF">
          <spine>
            <gap name="Gap" offset="0s" duration="2s" start="0s"/>
            <asset-clip ref="r2" name="Parent" offset="2s" start="10s" duration="4s">
              <asset-clip ref="r3" lane="-1" name="SFX" offset="11s" start="0s" duration="1s"/>
              <marker start="3s" duration="1/24s" value="External cue"/>
            </asset-clip>
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>"#;
    let xml_imp = import_fcpxml_to_timeline(
        ext_xml,
        "ext_xml",
        1920,
        1080,
        &InterchangeImportOptions {
            replace_existing: true,
            ..Default::default()
        },
    )
    .expect("import external fcpxml");
    // Connected SFX offset = 11s relative to parent.start=10s -> parent_abs=2s + 1s = 3s (frame 72)
    let audio_track = xml_imp
        .sequence
        .tracks
        .iter()
        .find(|t| t.kind.is_audio())
        .expect("audio track");
    assert_eq!(audio_track.clips[0].start_frame, Some(72));
    assert_eq!(audio_track.clips[0].duration_frames, Some(24));
    assert_eq!(xml_imp.sequence.markers.len(), 1);
}

#[test]
fn s4_malformed_xxe_overflow_and_invalid_inputs_are_rejected_without_mutation() {
    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "Guard Test".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = snap.document.id;
    let before = app.get_timeline(&pid).expect("before timeline");

    // 1. Oversize > 4 MiB
    let huge = "A".repeat(MAX_INTERCHANGE_BYTES + 1);
    assert!(import_edl_to_timeline(&huge, "p", 1920, 1080, &Default::default()).is_err());
    assert!(import_fcpxml_to_timeline(&huge, "p", 1920, 1080, &Default::default()).is_err());

    // 2. XXE / DOCTYPE / wrong version
    let xxe = r#"<?xml version="1.0"?><!DOCTYPE fcpxml [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><fcpxml version="1.11"><resources/></fcpxml>"#;
    assert!(import_fcpxml_to_timeline(xxe, "p", 1920, 1080, &Default::default()).is_err());
    let wrong_ver = r#"<fcpxml version="1.9"><resources><format id="r1" frameDuration="1/24s"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine/></sequence></project></event></library></fcpxml>"#;
    assert!(import_fcpxml_to_timeline(wrong_ver, "p", 1920, 1080, &Default::default()).is_err());

    // 3. Deep nesting > MAX_XML_DEPTH
    let mut deep = String::new();
    for _ in 0..=MAX_XML_DEPTH {
        deep.push_str("<a>");
    }
    for _ in 0..=MAX_XML_DEPTH {
        deep.push_str("</a>");
    }
    assert!(import_fcpxml_to_timeline(&deep, "p", 1920, 1080, &Default::default()).is_err());

    // 4. Forbidden chars (U+2028, U+2029, U+FEFF, NUL)
    for ch in ['\u{2028}', '\u{2029}', '\u{feff}', '\0'] {
        let bad = format!("TITLE: test{ch}\nFCM: NON-DROP FRAME\n");
        assert!(import_edl_to_timeline(&bad, "p", 1920, 1080, &Default::default()).is_err());
    }

    // 5. Disallowed URI scheme / host-bearing file:// / decoded CRLF
    for bad_src in [
        "https://evil.example/a.mp4",
        "file://evil.example/a.mp4",
        "file:///a%0D%0Ab.mp4",
    ] {
        let xml = format!(
            r#"<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/24s"/><asset id="r2" name="a" src="{bad_src}" hasVideo="1"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine/></sequence></project></event></library></fcpxml>"#
        );
        assert!(
            import_fcpxml_to_timeline(&xml, "p", 1920, 1080, &Default::default()).is_err(),
            "should reject bad src: {bad_src}"
        );
    }

    // 6. Zero denominator / negative connected offset / non-monotonic timeMap
    let zero_den = r#"<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/0s"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine/></sequence></project></event></library></fcpxml>"#;
    assert!(import_fcpxml_to_timeline(zero_den, "p", 1920, 1080, &Default::default()).is_err());
    let neg_child = r#"<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/24s"/><asset id="r2" name="a" src="file:///a.mp4" hasVideo="1"/></resources><library><event name="e"><project name="p"><sequence format="r1" tcStart="0s"><spine><asset-clip ref="r2" offset="1s" start="10s" duration="2s"><asset-clip ref="r2" lane="-1" offset="0s" start="0s" duration="1s"/></asset-clip></spine></sequence></project></event></library></fcpxml>"#;
    assert!(import_fcpxml_to_timeline(neg_child, "p", 1920, 1080, &Default::default()).is_err());
    let bad_tm = r#"<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/24s"/><asset id="r2" name="a" src="file:///a.mp4" hasVideo="1"/></resources><library><event name="e"><project name="p"><sequence format="r1" tcStart="0s"><spine><asset-clip ref="r2" offset="0s" start="0s" duration="2s"><timeMap><timept time="1s" value="1s"/><timept time="0s" value="2s"/></timeMap></asset-clip></spine></sequence></project></event></library></fcpxml>"#;
    assert!(import_fcpxml_to_timeline(bad_tm, "p", 1920, 1080, &Default::default()).is_err());

    // 7. DF dropped frame numbers & FCM mismatches
    assert!(parse_timecode_to_frame(
        "00;01;00;00",
        RationalFps::FPS_29_97,
        TimecodeDisplayMode::DropFrame
    )
    .is_err());
    assert!(parse_timecode_to_frame(
        "00;01;00;01",
        RationalFps::FPS_29_97,
        TimecodeDisplayMode::DropFrame
    )
    .is_err());
    assert!(parse_timecode_to_frame(
        "00;01;00;03",
        RationalFps::FPS_59_94,
        TimecodeDisplayMode::DropFrame
    )
    .is_err());
    assert!(parse_timecode_to_frame(
        "00;00;00;00",
        RationalFps::FPS_24,
        TimecodeDisplayMode::DropFrame
    )
    .is_err());
    assert!(parse_timecode_to_frame(
        "00:00:00:00",
        RationalFps::FPS_29_97,
        TimecodeDisplayMode::DropFrame
    )
    .is_err());
    assert!(parse_timecode_to_frame(
        "00;00;00;00",
        RationalFps::FPS_29_97,
        TimecodeDisplayMode::NonDropFrame
    )
    .is_err());

    // 8. EDL rec_out <= rec_in, orphan M2, out-of-range speed, strict format
    let bad_rec = "TITLE: Bad\nFCM: NON-DROP FRAME\n001  AX  V  C  00:00:00:00 00:00:01:00 00:00:02:00 00:00:01:00\n";
    assert!(import_edl_to_timeline(bad_rec, "p", 1920, 1080, &Default::default()).is_err());
    let orphan_m2 = "TITLE: Bad\nFCM: NON-DROP FRAME\nM2  AX  048.0  00:00:00:00\n";
    assert!(import_edl_to_timeline(orphan_m2, "p", 1920, 1080, &Default::default()).is_err());
    let bad_speed = "TITLE: Bad\nFCM: NON-DROP FRAME\n001  AX  V  C  00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00\nM2  AX  999.0  00:00:00:00\n";
    assert!(import_edl_to_timeline(bad_speed, "p", 1920, 1080, &Default::default()).is_err());
    assert!(TimelineInterchangeFormat::parse_strict("EDL").is_err());
    assert!(TimelineInterchangeFormat::parse_strict("xml").is_err());

    // Ensure app timeline is completely unchanged after rejected imports
    let _ = app.import_timeline_interchange(
        &pid,
        TimelineInterchangeFormat::Fcpxml,
        xxe,
        &InterchangeImportOptions::default(),
        "test",
    );
    let after = app.get_timeline(&pid).expect("after timeline");
    assert_eq!(after, before);
}

#[test]
fn s5_append_cascades_remapped_ids_rejects_fps_mismatch_and_supports_undo_redo() {
    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "Merge Test".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = snap.document.id;

    let rate = RationalFps::FPS_24;
    let mut seed = build_rich_sequence(rate, false);
    seed.speed_ramps.push(SpeedRampSpec::new(
        "clip_v1_1",
        vec![
            SpeedRampSegment {
                start_ms: 0,
                end_ms: 2_000,
                speed: 2.0,
            },
            SpeedRampSegment {
                start_ms: 2_000,
                end_ms: 5_000,
                speed: 0.5,
            },
        ],
    ));
    let fcpxml_24 = export_timeline_to_fcpxml(&seed, &InterchangeExportOptions::default())
        .expect("export 24fps")
        .content;

    // 1. Replace existing = true seeds the project
    app.import_timeline_interchange(
        &pid,
        TimelineInterchangeFormat::Fcpxml,
        &fcpxml_24,
        &InterchangeImportOptions {
            replace_existing: true,
            ..Default::default()
        },
        "test",
    )
    .expect("seed import");
    let after_seed = app.get_timeline(&pid).expect("after seed");
    assert_eq!(after_seed.tracks[0].clips.len(), 2);
    assert_eq!(after_seed.speed_ramps.len(), 1);

    // 2. Append with default replace_existing: false remaps colliding clip IDs AND cascades speed_ramps
    app.import_timeline_interchange(
        &pid,
        TimelineInterchangeFormat::Fcpxml,
        &fcpxml_24,
        &InterchangeImportOptions::default(),
        "test",
    )
    .expect("append import");
    let after_append = app.get_timeline(&pid).expect("after append");
    assert_eq!(after_append.tracks[0].clips.len(), 4);
    assert_eq!(after_append.speed_ramps.len(), 2);
    assert_ne!(
        after_append.speed_ramps[0].clip_id,
        after_append.speed_ramps[1].clip_id
    );
    assert!(after_append
        .find_clip(&after_append.speed_ramps[1].clip_id)
        .is_some());

    // 3. Mismatched fps append (23.976 into 24) is rejected without mutating
    let seq_23976 = build_rich_sequence(RationalFps::FPS_23_976, false);
    let edl_23976 = export_timeline_to_edl(&seq_23976, &InterchangeExportOptions::default())
        .expect("export 23.976")
        .content;
    assert!(app
        .import_timeline_interchange(
            &pid,
            TimelineInterchangeFormat::Edl,
            &edl_23976,
            &InterchangeImportOptions::default(),
            "test",
        )
        .is_err());
    assert_eq!(app.get_timeline(&pid).unwrap(), after_append);

    // 4. Empty append is a strict no-op (revision unchanged)
    let empty_edl = "TITLE: Empty\nFCM: NON-DROP FRAME\n* SHITATEYA_FPS: 24/1\n";
    let empty_res = app
        .import_timeline_interchange(
            &pid,
            TimelineInterchangeFormat::Edl,
            empty_edl,
            &InterchangeImportOptions::default(),
            "test",
        )
        .expect("empty append");
    assert_eq!(empty_res.sequence.revision, after_append.revision);

    // 5. Undo / Redo roundtrip
    app.undo(&pid, "test").expect("undo");
    assert_eq!(app.get_timeline(&pid).unwrap().tracks[0].clips.len(), 2);
    app.redo(&pid, "test").expect("redo");
    assert_eq!(app.get_timeline(&pid).unwrap().tracks[0].clips.len(), 4);
}
