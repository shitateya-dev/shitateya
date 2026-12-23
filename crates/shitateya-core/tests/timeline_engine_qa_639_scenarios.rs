//! 利用者シナリオ正本: docs/system/scenarios/timeline-engine-qa-639.md（Issue #639）
//!
//! 1. シナリオ A: 自動編集トランザクションの選択的取り消し（`force = false` / `force = true` ともに対象外の手直し保護）、
//!    削除済み対象への適用前競合検出、`EnsureClipOnTrack` の既存クリップ維持とシーケンス全体での重複 ID 拒否。
//! 2. シナリオ B: スマートレンダーキャッシュの有理数 FPS 分離・正規化同値性、
//!    非表示トラック（`visible = false` / `muted = true` / `hide_matte_source = true`）上のマット源ファイル差し替えと
//!    マット源付随設定（連番 PNG・ブレンド・3D・トラッキング・速度ランプ・遷移・`custom_luts`）変更の選択的無効化、
//!    および 23.976fps 長尺スライス境界の厳密フレーム番号一致。
//! 3. シナリオ C: 型抜き合成（トラックマット）と切り替え効果（CrossDissolve / DipToColor / Slide）共存時の
//!    確認再生全区間（`incoming`・`outgoing`・`blend_with_previous: true` の DipToColor）での型抜き維持と、
//!    端数あり FPS におけるマット源アクティブ判定。
//! 4. シナリオ D: ドロップフレーム時間表示の極端値飽和防御（折り返し防止・59.94 DF 境界含む）と
//!    A/V 同期監査の NaN / Inf 伝播（順序非依存）。
//! 5. シナリオ E: セルタイムシートの重複レイヤー ID 検証（`validate` / `shift_exposure_start` / `update_cell_image`）。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use image::{ImageBuffer, Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::RealTimelineFrameRenderer;
use shitateya_core::features::timeline::application::ports::TimelineFrameRendererPort;
use shitateya_core::features::timeline::domain::cel_timesheet::{
    CelExposureRun, CelSheetLayer, CelTimesheetSpec,
};
use shitateya_core::features::timeline::domain::compound::{
    ClipSceneSettingRefs, CompoundClipDefinition,
};
use shitateya_core::features::timeline::domain::idempotent_tx::{
    compute_clip_state_hash, compute_compound_state_hash, execute_idempotent_transaction,
    undo_edit_transaction, EditTransactionStatus, EditTransactionStep,
    ExecuteIdempotentTransactionRequest,
};
use shitateya_core::features::timeline::domain::preview_cache::{
    collect_visual_source_paths, slice_sequence_for_preview_segment, PreviewCachePlanner,
    PreviewCacheSegmentState, SourceFileFingerprint,
};
use shitateya_core::features::timeline::domain::rational_time::{
    audit_av_sync_cues, format_timecode_for_frame, AvSyncCueSample, RationalFps,
    TimecodeDisplayMode,
};
use shitateya_core::features::timeline::domain::track_matte::{ClipTrackMatteSpec, TrackMatteMode};
use shitateya_core::features::timeline::domain::{
    ActiveFrameLayer, ActiveLayerTransition, ClipAdvancedColorSpec, ClipColorAdjustment,
    ClipFitMode, ClipLutSpec, ClipMotionTrackingSpec, ClipTransform, CustomLutEntry, EasingKind,
    GapPolicy, ImageSequenceClipSpec, KeyframeProperty, KeyframeSpec, Model3dClipSpec,
    MotionTrackPinSpec, PreviewTransitionMode, SpeedRampSegment, SpeedRampSpec,
    StyledTransitionSpec, TimelineBlendMode, TimelineClip, TimelineError, TimelineFrameSpec,
    TimelineSequence, TimelineTrack, TrackKind, TransitionKind, TransitionSpec, TransitionStyle,
};

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "shitateya_qa_639_{label}_{}_{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_solid_png(path: &Path, w: u32, h: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(w, h, Rgba(rgba));
    img.save(path).expect("save solid png");
}

fn write_top_half_matte_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 0..(h / 2) {
        for x in 0..w {
            img.put_pixel(x, y, Rgba([255, 255, 255, 255]));
        }
    }
    img.save(path).expect("save top-half matte png");
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &str,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string(),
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
        fit_mode: Some(ClipFitMode::Cover),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn make_track(id: &str, clips: Vec<TimelineClip>) -> TimelineTrack {
    TimelineTrack {
        id: id.to_string(),
        name: id.to_string(),
        kind: TrackKind::Video,
        clips,
        subtitle_cues: Vec::new(),
        muted: false,
        visible: true,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        solo: false,
        default_fit_mode: Some(ClipFitMode::Cover),
        default_subtitle_style: None,
    }
}

fn make_seq(project_id: &str, width: u32, height: u32, fps: u32) -> TimelineSequence {
    TimelineSequence::default_studio_layout(project_id.to_string(), width, height, fps)
}

fn make_compound(id: &str, name: &str) -> CompoundClipDefinition {
    CompoundClipDefinition {
        id: id.to_string(),
        name: name.to_string(),
        duration_ms: 2_000,
        tracks: vec![make_track("cv1", Vec::new())],
        adjustment_clips: Vec::new(),
        audio_split_edits: Vec::new(),
        speed_ramps: Vec::new(),
        styled_transitions: Vec::new(),
        clip_blend_modes: BTreeMap::new(),
        clip_audio_dsp: BTreeMap::new(),
        clip_model3d: BTreeMap::new(),
        clip_scene_overlays: BTreeMap::new(),
        clip_advanced_color: BTreeMap::new(),
        clip_keyers: BTreeMap::new(),
        clip_motion_tracking: BTreeMap::new(),
        clip_scene_settings: BTreeMap::new(),
        clip_image_sequences: BTreeMap::new(),
        revision: 1,
    }
}

fn make_simple_lut(id: &str, scale: f64) -> CustomLutEntry {
    CustomLutEntry {
        id: id.to_string(),
        title: id.to_string(),
        cube_text: format!(
            "LUT_3D_SIZE 2\n0 0 0\n{scale} 0 0\n0 {scale} 0\n{scale} {scale} 0\n0 0 {scale}\n{scale} 0 {scale}\n0 {scale} {scale}\n{scale} {scale} {scale}\n"
        ),
    }
}

fn decode_png(bytes: &[u8]) -> ImageBuffer<Rgba<u8>, Vec<u8>> {
    image::load_from_memory(bytes)
        .expect("decode rendered png")
        .to_rgba8()
}

fn region_max_red(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> u8 {
    let mut max_r = 0u8;
    for y in y0..y1 {
        for x in x0..x1 {
            max_r = max_r.max(img.get_pixel(x, y)[0]);
        }
    }
    max_r
}

fn find_clip_mut<'a>(seq: &'a mut TimelineSequence, clip_id: &str) -> &'a mut TimelineClip {
    seq.tracks
        .iter_mut()
        .flat_map(|t| t.clips.iter_mut())
        .find(|c| c.id == clip_id)
        .expect("clip must exist")
}

// =========================================================================
// シナリオ A: 自動編集トランザクションの選択的取り消し・削除済み競合・重複 ID 拒否
// =========================================================================

#[test]
fn scenario_a_selective_undo_deleted_conflict_and_duplicate_clip_id_guard() {
    let mut seq = make_seq("proj_qa_639", 640, 360, 30);
    seq.tracks = vec![
        make_track(
            "v1",
            vec![
                make_clip("clip_a", "A_orig", "/tmp/a.png", 0, 3_000),
                make_clip("clip_b", "B_orig", "/tmp/b.png", 3_000, 3_000),
            ],
        ),
        make_track("v2", Vec::new()),
    ];
    seq.compound_definitions
        .insert("comp_1".to_string(), make_compound("comp_1", "Comp_orig"));

    // 1. tx_1: clip_a をリネームし、新規クリップ clip_added を v2 に追加
    let tx1 = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_tx1".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "自動編集1".to_string(),
            source_label: "agent".to_string(),
            steps: vec![
                EditTransactionStep::RenameClip {
                    target_clip_id: Some("clip_a".to_string()),
                    target_name_hint: None,
                    new_name: "A_auto".to_string(),
                },
                EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v2".to_string(),
                    clip: make_clip("clip_added", "Added", "/tmp/added.png", 0, 1_000),
                },
            ],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("execute tx1");
    assert!(tx1.applied);

    // tx_1 適用後に人が対象外の要素を編集・追加する
    find_clip_mut(&mut seq, "clip_b").name = "B_human".to_string();
    let human_scene_settings = ClipSceneSettingRefs {
        character_ids: vec!["char_aoi".to_string()],
        location_id: Some("loc_station".to_string()),
        ..ClipSceneSettingRefs::default()
    };
    seq.clip_scene_settings
        .insert("clip_b".to_string(), human_scene_settings.clone());
    seq.tracks[0].clips.push(make_clip(
        "clip_c_human",
        "C_human",
        "/tmp/c.png",
        6_000,
        1_000,
    ));
    seq.compound_definitions.insert(
        "comp_human".to_string(),
        make_compound("comp_human", "Comp_human"),
    );

    // 2. force = false で tx_1 を取り消しても対象外の手直し・追加は一切消えない
    let undone_tx1 = undo_edit_transaction(&mut seq, &tx1.record.tx_id, false).expect("undo tx1");
    assert_eq!(undone_tx1.status, EditTransactionStatus::Undone);
    assert_eq!(seq.find_clip("clip_a").unwrap().1.name, "A_orig");
    assert!(seq.find_clip("clip_added").is_none());
    assert_eq!(
        seq.find_clip("clip_b").unwrap().1.name,
        "B_human",
        "undoing tx1 must preserve human rename on untouched clip_b"
    );
    assert_eq!(
        seq.clip_scene_settings.get("clip_b"),
        Some(&human_scene_settings),
        "undoing tx1 must preserve human scene settings on untouched clip_b"
    );
    assert!(
        seq.find_clip("clip_c_human").is_some(),
        "undoing tx1 must preserve human-added clip_c_human"
    );
    assert!(
        seq.compound_definitions.contains_key("comp_human"),
        "undoing tx1 must preserve human-added comp_human"
    );

    // 2b. force = true でも対象外の手直し・追加は一切消えない
    let tx_force = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_force".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "強制取消テスト".to_string(),
            source_label: "agent".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_a".to_string()),
                target_name_hint: None,
                new_name: "A_force_auto".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("execute tx_force");
    find_clip_mut(&mut seq, "clip_a").name = "A_human_conflict".to_string();
    find_clip_mut(&mut seq, "clip_b").name = "B_human_v2".to_string();

    // 対象そのものへの手直しは force = false で拒否される
    assert!(undo_edit_transaction(&mut seq, &tx_force.record.tx_id, false).is_err());
    assert_eq!(seq.find_clip("clip_a").unwrap().1.name, "A_human_conflict");

    // force = true なら clip_a は戻るが clip_b / clip_c_human / comp_human は維持される
    undo_edit_transaction(&mut seq, &tx_force.record.tx_id, true).expect("force undo tx_force");
    assert_eq!(seq.find_clip("clip_a").unwrap().1.name, "A_orig");
    assert_eq!(
        seq.find_clip("clip_b").unwrap().1.name,
        "B_human_v2",
        "force undo must still preserve untouched clip_b"
    );
    assert!(seq.find_clip("clip_c_human").is_some());
    assert!(seq.compound_definitions.contains_key("comp_human"));

    // 3. RenameCompoundClip の選択的取り消し（他のクリップや追加複合クリップを壊さない）
    let tx_comp = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_comp".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "複合名変更".to_string(),
            source_label: "agent".to_string(),
            steps: vec![EditTransactionStep::RenameCompoundClip {
                compound_id: "comp_1".to_string(),
                new_name: "Comp_auto".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("execute tx_comp");
    find_clip_mut(&mut seq, "clip_b").name = "B_human_v3".to_string();
    undo_edit_transaction(&mut seq, &tx_comp.record.tx_id, false).expect("undo tx_comp");
    assert_eq!(seq.compound_definitions["comp_1"].name, "Comp_orig");
    assert_eq!(seq.find_clip("clip_b").unwrap().1.name, "B_human_v3");
    assert!(seq.compound_definitions.contains_key("comp_human"));

    // 4. EnsureClipOnTrack の既存維持 & シーケンス全体での重複 ID 拒否
    let clip_a_before = seq.find_clip("clip_a").unwrap().1.clone();
    let tx5 = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_tx5".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "既存維持".to_string(),
            source_label: "agent".to_string(),
            steps: vec![EditTransactionStep::EnsureClipOnTrack {
                track_id: "v1".to_string(),
                clip: make_clip("clip_a", "A_copy_different", "/tmp/other.png", 0, 1_000),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("execute tx5");
    undo_edit_transaction(&mut seq, &tx5.record.tx_id, false).expect("undo tx5");
    assert_eq!(
        seq.find_clip("clip_a").map(|(_, c)| c),
        Some(&clip_a_before),
        "undoing EnsureClipOnTrack for an already-existing clip must not delete or alter it"
    );

    // 別トラック v2 へ同じ ID clip_a を追加しようとすると拒否される
    let dup_res = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_dup_cross".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "重複登録".to_string(),
            source_label: "agent".to_string(),
            steps: vec![EditTransactionStep::EnsureClipOnTrack {
                track_id: "v2".to_string(),
                clip: make_clip("clip_a", "A_dup", "/tmp/a.png", 0, 1_000),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(
        dup_res.is_err(),
        "EnsureClipOnTrack must reject duplicate clip id on another track"
    );
    assert!(!seq.tracks[1].clips.iter().any(|c| c.id == "clip_a"));

    // 同一 tx 内で新規 ID clip_same を v1 と v2 へ追加しようとするとロールバックされる
    let dup_same_tx = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_dup_same_tx".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "同一tx重複".to_string(),
            source_label: "agent".to_string(),
            steps: vec![
                EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v1".to_string(),
                    clip: make_clip("clip_same", "Same1", "/tmp/s.png", 7_000, 500),
                },
                EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v2".to_string(),
                    clip: make_clip("clip_same", "Same2", "/tmp/s.png", 7_000, 500),
                },
            ],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(
        dup_same_tx.is_err(),
        "EnsureClipOnTrack must reject duplicate clip id introduced within the same transaction"
    );
    assert!(seq.find_clip("clip_same").is_none());

    // 5. 削除済み対象への適用前競合検出（clip / compound 両方）
    seq.tracks[0]
        .clips
        .push(make_clip("clip_x", "X", "/tmp/x.png", 8_000, 500));
    let hash_x = compute_clip_state_hash(&seq, "clip_x").expect("hash_x");
    seq.tracks[0].clips.retain(|c| c.id != "clip_x");
    let tracks_before = seq.tracks.clone();

    let conflict_clip = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_del_clip".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "削除後再作成".to_string(),
            source_label: "agent".to_string(),
            steps: vec![EditTransactionStep::EnsureClipOnTrack {
                track_id: "v1".to_string(),
                clip: make_clip("clip_x", "X_revived", "/tmp/x.png", 8_000, 500),
            }],
            expected_target_hashes: BTreeMap::from([("clip_x".to_string(), hash_x)]),
        },
    )
    .expect("conflict outcome expected");
    assert!(conflict_clip.conflicted);
    assert!(!conflict_clip.applied);
    assert_eq!(
        conflict_clip.record.status,
        EditTransactionStatus::Conflicted
    );
    assert!(seq.find_clip("clip_x").is_none());
    assert_eq!(seq.tracks, tracks_before);
    assert_eq!(
        seq.edit_transactions.last().map(|r| r.status),
        Some(EditTransactionStatus::Conflicted)
    );

    seq.compound_definitions
        .insert("comp_old".to_string(), make_compound("comp_old", "Old"));
    let hash_comp_old = compute_compound_state_hash(&seq, "comp_old").expect("hash_comp_old");
    seq.compound_definitions.remove("comp_old");

    let conflict_comp = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_del_comp".to_string()),
            expected_project_id: Some("proj_qa_639".to_string()),
            label: "削除済み複合".to_string(),
            source_label: "agent".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_a".to_string()),
                target_name_hint: None,
                new_name: "ShouldNotApply".to_string(),
            }],
            expected_target_hashes: BTreeMap::from([(
                "compound:comp_old".to_string(),
                hash_comp_old,
            )]),
        },
    )
    .expect("compound conflict outcome expected");
    assert!(conflict_comp.conflicted);
    assert!(!conflict_comp.applied);
    assert!(!seq.compound_definitions.contains_key("comp_old"));
    assert_eq!(seq.find_clip("clip_a").unwrap().1.name, "A_orig");
}

// =========================================================================
// シナリオ B: 先行描画キャッシュの有理数 FPS・非表示マット源更新・境界計算
// =========================================================================

#[test]
fn scenario_b_preview_cache_rational_fps_hidden_matte_invalidation_and_slicing() {
    let base_seq = |int_fps: u32, num: Option<u32>, den: Option<u32>| {
        let mut seq = make_seq("proj_cache_639", 320, 180, int_fps);
        seq.fps_num = num;
        seq.fps_den = den;
        seq.tracks = vec![make_track(
            "v1",
            vec![make_clip("c1", "Clip1", "/tmp/c1.png", 0, 2_000)],
        )];
        seq
    };
    let plan_hash = |seq: &TimelineSequence| {
        PreviewCachePlanner::build_plan(seq, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        })
        .segments[0]
            .hash
            .clone()
    };

    // B.1: 整数 FPS と有理数 FPS のハッシュ分離
    assert_ne!(
        plan_hash(&base_seq(24, None, None)),
        plan_hash(&base_seq(24, Some(24_000), Some(1_001))),
        "24/1 and 24000/1001 must produce distinct cache hashes"
    );
    assert_ne!(
        plan_hash(&base_seq(30, None, None)),
        plan_hash(&base_seq(30, Some(30_000), Some(1_001))),
        "30/1 and 30000/1001 must produce distinct cache hashes"
    );
    assert_ne!(
        plan_hash(&base_seq(60, None, None)),
        plan_hash(&base_seq(60, Some(60_000), Some(1_001))),
        "60/1 and 60000/1001 must produce distinct cache hashes"
    );
    // 正規化同値性
    let h_24_implicit = plan_hash(&base_seq(24, None, None));
    let h_24_explicit = plan_hash(&base_seq(24, Some(24), Some(1)));
    let h_24_unreduced = plan_hash(&base_seq(24, Some(48), Some(2)));
    assert_eq!(h_24_implicit, h_24_explicit);
    assert_eq!(h_24_implicit, h_24_unreduced);

    // B.2: 非表示トラック / ミュートトラック / hide_matte_source 上のマット源差し替えと付随設定変更
    let fill_path = "/tmp/fill_639.png";
    let other_path = "/tmp/other_639.png";
    let matte_path = "/tmp/matte_639.png";
    let seq_frame_1 = "/tmp/matte_seq_1.png";
    let seq_frame_2 = "/tmp/matte_seq_2.png";

    for (label, v2_visible, v2_muted) in [
        ("hidden_track", false, false),
        ("muted_track", true, true),
        ("visible_auto_hidden_matte", true, false),
    ] {
        let mut seq = make_seq("proj_matte_cache_639", 320, 180, 30);
        let mut v2 = make_track(
            "v2",
            vec![make_clip("matte", "Matte", matte_path, 0, 2_000)],
        );
        v2.visible = v2_visible;
        v2.muted = v2_muted;
        seq.tracks = vec![
            make_track(
                "v1",
                vec![
                    make_clip("fill", "Fill", fill_path, 0, 2_000),
                    make_clip("other", "Other", other_path, 4_000, 2_000),
                ],
            ),
            v2,
        ];
        seq.set_clip_track_matte(
            "fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "matte".to_string(),
                mode: TrackMatteMode::Alpha,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
        )
        .expect("set track matte");

        let mut fps_before = BTreeMap::from([
            (
                fill_path.to_string(),
                SourceFileFingerprint {
                    path: fill_path.to_string(),
                    byte_len: 100,
                    modified_unix_ms: 1,
                    content_hash: "fill_v1".to_string(),
                },
            ),
            (
                other_path.to_string(),
                SourceFileFingerprint {
                    path: other_path.to_string(),
                    byte_len: 100,
                    modified_unix_ms: 1,
                    content_hash: "other_v1".to_string(),
                },
            ),
            (
                matte_path.to_string(),
                SourceFileFingerprint {
                    path: matte_path.to_string(),
                    byte_len: 100,
                    modified_unix_ms: 1,
                    content_hash: "matte_v1".to_string(),
                },
            ),
        ]);

        let before =
            PreviewCachePlanner::build_plan(&seq, 320, 180, None, 2_000, &fps_before, |_| {
                PreviewCacheSegmentState::Pending
            });
        fps_before.get_mut(matte_path).unwrap().content_hash = "matte_v2".to_string();
        let after =
            PreviewCachePlanner::build_plan(&seq, 320, 180, None, 2_000, &fps_before, |_| {
                PreviewCacheSegmentState::Pending
            });

        let all_sources = collect_visual_source_paths(&seq);
        assert!(
            all_sources.contains(&matte_path.to_string()),
            "[{label}] collect_visual_source_paths must include matte source"
        );
        let deps = PreviewCachePlanner::collect_segment_dependencies(&seq, 2_000);
        assert!(deps[0].source_paths.contains(&matte_path.to_string()));
        assert!(!deps[2].source_paths.contains(&matte_path.to_string()));

        let report = PreviewCachePlanner::analyze_invalidation(
            &before,
            &after,
            &seq,
            &[matte_path.to_string()],
        );
        assert_eq!(report.stale_hash_count, 0, "[{label}] stale_hash_count");
        assert_eq!(
            report.impacted_by_source.get(matte_path),
            Some(&vec![0]),
            "[{label}] impacted_by_source must match segment 0 only"
        );
        assert_eq!(
            report.invalidated_indices,
            vec![0],
            "[{label}] only segment 0 must invalidate on matte overwrite"
        );
        assert_eq!(
            report.reused_indices,
            vec![1, 2],
            "[{label}] unrelated segments 1 and 2 must be reused"
        );
    }

    // 非表示マット源の付随設定（連番PNG + 指紋 / blend / model3d / motion_tracking / speed_ramp / styled_transition / custom_lut 本体）
    let mut seq = make_seq("proj_matte_ext_639", 320, 180, 30);
    let mut v2 = make_track(
        "v2",
        vec![make_clip("matte", "Matte", matte_path, 0, 2_000)],
    );
    v2.visible = false;
    seq.tracks = vec![
        make_track(
            "v1",
            vec![
                make_clip("fill", "Fill", fill_path, 0, 2_000),
                make_clip("other", "Other", other_path, 4_000, 2_000),
            ],
        ),
        v2,
    ];
    seq.set_clip_track_matte(
        "fill",
        Some(ClipTrackMatteSpec {
            matte_clip_id: "matte".to_string(),
            mode: TrackMatteMode::Alpha,
            hide_matte_source: true,
            feather_px: 0.0,
            enabled: true,
        }),
    )
    .expect("set matte");

    let mut fps = BTreeMap::from([
        (
            seq_frame_1.to_string(),
            SourceFileFingerprint {
                path: seq_frame_1.to_string(),
                byte_len: 50,
                modified_unix_ms: 1,
                content_hash: "sf1_v1".to_string(),
            },
        ),
        (
            seq_frame_2.to_string(),
            SourceFileFingerprint {
                path: seq_frame_2.to_string(),
                byte_len: 50,
                modified_unix_ms: 1,
                content_hash: "sf2_v1".to_string(),
            },
        ),
    ]);
    let hashes_for = |s: &TimelineSequence, fp: &BTreeMap<String, SourceFileFingerprint>| {
        let p = PreviewCachePlanner::build_plan(s, 320, 180, None, 2_000, fp, |_| {
            PreviewCacheSegmentState::Pending
        });
        (p.segments[0].hash.clone(), p.segments[2].hash.clone())
    };

    // image sequence + frame fingerprint
    let (h0_prev, h2_prev) = hashes_for(&seq, &fps);
    let img_seq = ImageSequenceClipSpec::from_paths(
        &[seq_frame_1.to_string(), seq_frame_2.to_string()],
        GapPolicy::HoldPrevious,
        None,
    )
    .expect("image seq");
    seq.clip_image_sequences
        .insert("matte".to_string(), img_seq);
    let (h0_seq, h2_seq) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_prev, h0_seq,
        "matte image sequence change must invalidate seg 0"
    );
    assert_eq!(h2_prev, h2_seq, "unrelated seg 2 must not change");
    let deps_seq = PreviewCachePlanner::collect_segment_dependencies(&seq, 2_000);
    assert!(deps_seq[0].source_paths.contains(&seq_frame_1.to_string()));
    assert!(deps_seq[0].source_paths.contains(&seq_frame_2.to_string()));
    fps.get_mut(seq_frame_1).unwrap().content_hash = "sf1_v2".to_string();
    let (h0_seq_fp, h2_seq_fp) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_seq, h0_seq_fp,
        "matte image sequence frame fingerprint change must invalidate seg 0"
    );
    assert_eq!(h2_seq, h2_seq_fp);

    // blend mode
    seq.clip_blend_modes
        .insert("matte".to_string(), TimelineBlendMode::Screen);
    let (h0_blend, h2_blend) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_seq_fp, h0_blend,
        "matte blend mode change must invalidate seg 0"
    );
    assert_eq!(h2_seq_fp, h2_blend);

    // model3d
    seq.clip_model3d
        .insert("matte".to_string(), Model3dClipSpec::default());
    let (h0_3d, h2_3d) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_blend, h0_3d,
        "matte model3d change must invalidate seg 0"
    );
    assert_eq!(h2_blend, h2_3d);

    // motion_tracking
    seq.clip_motion_tracking.insert(
        "matte".to_string(),
        ClipMotionTrackingSpec {
            stabilization: None,
            motion_track: None,
            pin: Some(MotionTrackPinSpec {
                source_clip_id: "other".to_string(),
                offset_x: 0.0,
                offset_y: 0.0,
                lock_x: true,
                lock_y: true,
            }),
        },
    );
    let (h0_mt, h2_mt) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_3d, h0_mt,
        "matte motion tracking change must invalidate seg 0"
    );
    assert_eq!(h2_3d, h2_mt);

    // speed_ramp
    seq.speed_ramps.push(SpeedRampSpec::new(
        "matte",
        vec![SpeedRampSegment {
            start_ms: 0,
            end_ms: 2_000,
            speed: 2.0,
        }],
    ));
    let (h0_sr, h2_sr) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_mt, h0_sr,
        "matte speed ramp change must invalidate seg 0"
    );
    assert_eq!(h2_mt, h2_sr);

    // styled_transition
    seq.styled_transitions.push(StyledTransitionSpec::new(
        "matte",
        TransitionStyle::GlitchRgb,
        300,
    ));
    let (h0_st, h2_st) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_sr, h0_st,
        "matte styled transition change must invalidate seg 0"
    );
    assert_eq!(h2_sr, h2_st);

    // custom_lut content update (same selected_lut_id)
    seq.custom_luts
        .insert("lut_a".to_string(), make_simple_lut("lut_a", 1.0));
    seq.clip_advanced_color.insert(
        "matte".to_string(),
        ClipAdvancedColorSpec {
            lut: Some(ClipLutSpec {
                selected_lut_id: Some("lut_a".to_string()),
                intensity: 1.0,
                bypassed: false,
            }),
            ..ClipAdvancedColorSpec::default()
        },
    );
    let (h0_lut1, h2_lut1) = hashes_for(&seq, &fps);
    seq.custom_luts
        .insert("lut_a".to_string(), make_simple_lut("lut_a", 0.5));
    let (h0_lut2, h2_lut2) = hashes_for(&seq, &fps);
    assert_ne!(
        h0_lut1, h0_lut2,
        "matte referenced custom_lut body change must invalidate seg 0"
    );
    assert_eq!(h2_lut1, h2_lut2);

    // B.3: 端数あり FPS (23.976) のスライス境界（厳密フレーム番号一致）
    let mut seq_23976 = make_seq("proj_slice_23976", 320, 180, 24);
    seq_23976
        .set_rational_fps(RationalFps::FPS_23_976, false)
        .expect("set rational fps");
    let mut clip_long = make_clip("clip_long", "Long", fill_path, 1_796_000, 6_000);
    clip_long.start_frame = Some(43_061);
    clip_long.duration_frames = Some(144);
    let mut sibling = make_clip("sibling", "Sibling", other_path, 1_799_000, 3_000);
    sibling.start_frame = Some(43_133);
    sibling.duration_frames = Some(72);
    // キーフレーム付きのため頭カットされず origin_ms = 1_799_000 を維持する
    sibling.keyframes = vec![
        KeyframeSpec {
            id: "skf1".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 0,
            value: 1.0,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "skf2".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 3_000,
            value: 1.2,
            easing: EasingKind::Linear,
        },
    ];
    seq_23976.tracks = vec![make_track("v1", vec![clip_long, sibling])];

    let sliced = slice_sequence_for_preview_segment(&seq_23976, 1_800_000, 1_802_000);
    let sliced_long = sliced
        .sequence
        .find_clip("clip_long")
        .expect("sliced clip_long")
        .1;
    // origin_ms = 1_799_000 -> origin_frames (23.976) = 43_133
    // seg_sf (23.976 @ 1_800_000) = 43_157 -> shifted start_frame = 43_157 - 43_133 = 24
    // rem_frames = (43_061 + 144) - 43_157 = 48
    assert_eq!(
        sliced_long.start_frame,
        Some(24),
        "sliced clip_long start_frame must use RationalFps::FPS_23_976"
    );
    assert_eq!(
        sliced_long.duration_frames,
        Some(48),
        "sliced clip_long duration_frames must use RationalFps::FPS_23_976"
    );

    // 尾カットケース: start_ms = 1_800_000, duration_ms = 10_000, seg_end = 1_801_943 -> target_dur = 2_063ms
    // （24fps では 50 コマ、23.976fps では 49 コマと明確に分かれる値）
    let mut seq_tail = make_seq("proj_tail_23976", 320, 180, 24);
    seq_tail
        .set_rational_fps(RationalFps::FPS_23_976, false)
        .expect("set rational fps");
    let mut clip_tail = make_clip("clip_tail", "Tail", fill_path, 1_800_000, 10_000);
    clip_tail.start_frame = Some(43_157);
    clip_tail.duration_frames = Some(240);
    seq_tail.tracks = vec![make_track("v1", vec![clip_tail])];
    let sliced_tail = slice_sequence_for_preview_segment(&seq_tail, 1_800_000, 1_801_943);
    let expected_tail_frames = RationalFps::FPS_23_976.duration_ms_to_frame_count(2_063);
    assert_eq!(expected_tail_frames, 49);
    assert_eq!(
        sliced_tail
            .sequence
            .find_clip("clip_tail")
            .unwrap()
            .1
            .duration_frames,
        Some(expected_tail_frames),
        "tail-clamped duration_frames must use RationalFps::FPS_23_976"
    );
}

// =========================================================================
// シナリオ C: 型抜き合成と切り替え効果共存時の確認再生 + 端数 FPS アクティブ判定
// =========================================================================

#[test]
fn scenario_c_track_matte_preserved_across_transitions_and_rational_fps() {
    let tmp = TempDirGuard::new("matte_transitions");
    let red_path = tmp.path("red.png");
    let green_path = tmp.path("green.png");
    let blue_path = tmp.path("blue.png");
    let matte_path = tmp.path("matte_top_half.png");

    let w = 200u32;
    let h = 120u32;
    write_solid_png(&red_path, w, h, [255, 0, 0, 255]);
    write_solid_png(&green_path, w, h, [0, 255, 0, 255]);
    write_solid_png(&blue_path, w, h, [0, 0, 255, 255]);
    write_top_half_matte_png(&matte_path, w, h);

    let renderer = RealTimelineFrameRenderer;

    // C.2: clip_next（全面赤＋上半分マット）に CrossDissolve / DipToColor / Slide を適用し 3 時刻を確認
    for (kind, times) in [
        (TransitionKind::CrossDissolve, vec![1_050u32, 1_200, 1_450]),
        (TransitionKind::DipToBlack, vec![1_050u32, 1_200, 1_450]),
        (TransitionKind::Slide, vec![1_050u32, 1_200, 1_450]),
    ] {
        let mut seq = make_seq("proj_matte_tr", w, h, 20);
        let mut next_clip = make_clip(
            "clip_next",
            "Next",
            red_path.to_str().unwrap(),
            1_000,
            1_000,
        );
        next_clip.transition_in = Some(TransitionSpec {
            kind,
            duration_ms: 400,
        });
        let mut v2 = make_track(
            "v2",
            vec![make_clip(
                "matte",
                "Matte",
                matte_path.to_str().unwrap(),
                0,
                2_000,
            )],
        );
        v2.visible = false;
        seq.tracks = vec![
            make_track(
                "v1",
                vec![
                    make_clip("clip_prev", "Prev", green_path.to_str().unwrap(), 0, 1_000),
                    next_clip,
                ],
            ),
            v2,
        ];
        seq.set_clip_track_matte(
            "clip_next",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "matte".to_string(),
                mode: TrackMatteMode::Alpha,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
        )
        .expect("set matte");

        for t in times {
            let spec = seq.build_frame_spec(t, None, "#000000".to_string());
            let rendered = renderer.render_frame(&spec).expect("render frame");
            let img = decode_png(&rendered.bytes);
            let top_red = region_max_red(&img, 10, 10, w - 10, h / 2 - 10);
            let bot_red = region_max_red(&img, 10, h / 2 + 10, w - 10, h - 10);
            if !(kind == TransitionKind::DipToBlack && t == 1_200) {
                assert!(
                    top_red > 15,
                    "[{kind:?} @ {t}ms] expected visible red inside top-half matte, got {top_red}"
                );
            }
            assert!(
                bot_red <= 2,
                "[{kind:?} @ {t}ms] red leaked outside bottom-half matte: max_r={bot_red}"
            );
        }
    }

    // C.3a: CrossDissolve 中に outgoing (clip_prev) 側へ型抜きが設定されているケース
    {
        let mut seq = make_seq("proj_matte_out", w, h, 20);
        let mut next_clip = make_clip(
            "clip_next",
            "Next",
            blue_path.to_str().unwrap(),
            1_000,
            1_000,
        );
        next_clip.transition_in = Some(TransitionSpec {
            kind: TransitionKind::CrossDissolve,
            duration_ms: 400,
        });
        let mut v2 = make_track(
            "v2",
            vec![make_clip(
                "matte",
                "Matte",
                matte_path.to_str().unwrap(),
                0,
                2_000,
            )],
        );
        v2.visible = false;
        seq.tracks = vec![
            make_track(
                "v1",
                vec![
                    make_clip("clip_prev", "Prev", red_path.to_str().unwrap(), 0, 1_000),
                    next_clip,
                ],
            ),
            v2,
        ];
        seq.set_clip_track_matte(
            "clip_prev",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "matte".to_string(),
                mode: TrackMatteMode::Alpha,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
        )
        .expect("set outgoing matte");

        for t in [1_050u32, 1_200] {
            let spec = seq.build_frame_spec(t, None, "#000000".to_string());
            let rendered = renderer
                .render_frame(&spec)
                .expect("render outgoing dissolve");
            let img = decode_png(&rendered.bytes);
            let top_red = region_max_red(&img, 10, 10, w - 10, h / 2 - 10);
            let bot_red = region_max_red(&img, 10, h / 2 + 10, w - 10, h - 10);
            assert!(
                top_red > 15,
                "[outgoing CrossDissolve @ {t}ms] expected red in top half, got {top_red}"
            );
            assert!(
                bot_red <= 2,
                "[outgoing CrossDissolve @ {t}ms] outgoing matte leaked into bottom half: max_r={bot_red}"
            );
        }
    }

    // C.3b: blend_with_previous = true の DipToColor 直接経路（TimelineFrameSpec）
    {
        let matte_layer = ActiveFrameLayer {
            track_id: "v2".to_string(),
            track_order: 1,
            clip_id: "matte".to_string(),
            source_path: matte_path.to_str().unwrap().to_string(),
            is_still_image: true,
            is_blank_frame: false,
            source_time_ms: 0,
            source_time_sec: Some(0.0),
            local_time_ms: 0,
            local_time_ms_f64: Some(0.0),
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            effects: Vec::new(),
            fit_mode: ClipFitMode::Cover,
            blend_mode: TimelineBlendMode::Normal,
            smooth_zoom: true,
            transition: None,
            model3d: None,
            advanced_color: None,
            keyer: None,
            motion_track: None,
            track_matte: None,
            depth_plane: None,
        };
        let prev_layer = ActiveFrameLayer {
            clip_id: "prev".to_string(),
            track_id: "v1".to_string(),
            track_order: 0,
            source_path: green_path.to_str().unwrap().to_string(),
            ..matte_layer.clone()
        };
        let incoming_layer = ActiveFrameLayer {
            clip_id: "incoming".to_string(),
            track_id: "v1".to_string(),
            track_order: 0,
            source_path: red_path.to_str().unwrap().to_string(),
            transition: Some(ActiveLayerTransition {
                blend_with_previous: true,
                mode: PreviewTransitionMode::DipToColor,
                progress: 0.75,
                dip_color_hex: Some("#000000".to_string()),
                blur_sigma: 0.0,
                wipe_angle_deg: 0.0,
                styled_effect: None,
            }),
            track_matte: Some(ClipTrackMatteSpec {
                matte_clip_id: "matte".to_string(),
                mode: TrackMatteMode::Alpha,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
            ..matte_layer.clone()
        };
        let spec = TimelineFrameSpec {
            project_id: "proj_dip_direct".to_string(),
            revision: 1,
            time_ms: 1_200,
            frame_index: 24,
            fps: 20,
            fps_num: None,
            fps_den: None,
            width: w,
            height: h,
            preview_scale: 1.0,
            background_hex: "#000000".to_string(),
            all_video_track_ids: vec!["v1".to_string(), "v2".to_string()],
            video_track_ids: vec!["v1".to_string()],
            layers: vec![prev_layer, incoming_layer],
            track_matte_sources: BTreeMap::from([("matte".to_string(), matte_layer)]),
            adjustment_clips: Vec::new(),
            trim_paths: Vec::new(),
            particle_layers: Vec::new(),
            depth_camera: None,
            subtitles: Vec::new(),
            custom_luts: BTreeMap::new(),
        };
        let rendered = renderer.render_frame(&spec).expect("render direct dip");
        let img = decode_png(&rendered.bytes);
        let top_red = region_max_red(&img, 10, 10, w - 10, h / 2 - 10);
        let bot_red = region_max_red(&img, 10, h / 2 + 10, w - 10, h - 10);
        assert!(top_red > 15, "direct DipToColor must show red in top half");
        assert!(
            bot_red <= 2,
            "direct DipToColor must preserve matte in bottom half: max_r={bot_red}"
        );
    }

    // C.4: 端数あり FPS (23.976) におけるマット源アクティブ判定
    {
        let mut seq = make_seq("proj_matte_23976", w, h, 24);
        seq.set_rational_fps(RationalFps::FPS_23_976, false)
            .expect("set rational fps");
        let mut matte_clip = make_clip(
            "matte",
            "Matte",
            matte_path.to_str().unwrap(),
            1_800_000,
            500,
        );
        matte_clip.start_frame = None;
        matte_clip.duration_frames = Some(10);
        let mut v2 = make_track("v2", vec![matte_clip]);
        v2.visible = false;
        seq.tracks = vec![
            make_track(
                "v1",
                vec![make_clip(
                    "fill",
                    "Fill",
                    red_path.to_str().unwrap(),
                    1_800_000,
                    500,
                )],
            ),
            v2,
        ];
        seq.set_clip_track_matte(
            "fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "matte".to_string(),
                mode: TrackMatteMode::Alpha,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
        )
        .expect("set matte 23.976");

        let spec_active = seq.build_frame_spec_at_frame(43_157, None, "#000000".to_string());
        assert!(
            spec_active.track_matte_sources.contains_key("matte"),
            "matte source must be active at rational frame 43_157 (23.976fps @ 1_800_000ms)"
        );
        let spec_after = seq.build_frame_spec_at_frame(43_167, None, "#000000".to_string());
        assert!(
            !spec_after.track_matte_sources.contains_key("matte"),
            "matte source must be inactive at rational frame 43_167"
        );
    }
}

// =========================================================================
// シナリオ D: ドロップフレーム飽和防御 & A/V 同期監査の NaN / Inf 伝播
// =========================================================================

#[test]
fn scenario_d_drop_frame_overflow_guard_and_av_sync_non_finite_propagation() {
    // D.1: 標準境界値（29.97 DF / 59.94 DF）
    assert_eq!(
        format_timecode_for_frame(0, RationalFps::FPS_29_97, TimecodeDisplayMode::DropFrame),
        "00;00;00;00"
    );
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
        format_timecode_for_frame(0, RationalFps::FPS_59_94, TimecodeDisplayMode::DropFrame),
        "00;00;00;00"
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
    assert_eq!(
        format_timecode_for_frame(
            35_964,
            RationalFps::FPS_59_94,
            TimecodeDisplayMode::DropFrame
        ),
        "00;10;00;00"
    );

    // 極端なコマ番号でパニックせず折り返しも起きないこと
    for rate in [RationalFps::FPS_29_97, RationalFps::FPS_59_94] {
        let tc_prev =
            format_timecode_for_frame(u64::MAX - 10, rate, TimecodeDisplayMode::DropFrame);
        let tc_max = format_timecode_for_frame(u64::MAX, rate, TimecodeDisplayMode::DropFrame);
        let parse_parts = |tc: &str| -> (u64, u64, u64, u64) {
            let p: Vec<u64> = tc
                .split(';')
                .map(|s| s.parse().expect("numeric tc part"))
                .collect();
            assert_eq!(p.len(), 4, "expected HH;MM;SS;FF got {tc}");
            (p[0], p[1], p[2], p[3])
        };
        let prev = parse_parts(&tc_prev);
        let max = parse_parts(&tc_max);
        assert!(prev.0 > 0, "prev timecode wrapped to hour 0: {tc_prev}");
        assert!(max.0 > 0, "max timecode wrapped to hour 0: {tc_max}");
        assert!(
            max >= prev,
            "drop-frame timecode must stay monotonic at u64::MAX: prev={tc_prev}, max={tc_max}"
        );
    }

    // D.2: A/V 同期監査の NaN / Inf 伝播（順序非依存）
    let valid = AvSyncCueSample {
        label: "ok".to_string(),
        nominal_time_sec: 0.0,
        video_flash_sec: 1.0,
        audio_beep_sec: 1.0,
    };
    let cases = [
        (
            "valid_then_nan_video",
            vec![
                valid.clone(),
                AvSyncCueSample {
                    label: "nan_v".to_string(),
                    nominal_time_sec: 5.0,
                    video_flash_sec: f64::NAN,
                    audio_beep_sec: 5.0,
                },
            ],
        ),
        (
            "nan_video_then_valid",
            vec![
                AvSyncCueSample {
                    label: "nan_v".to_string(),
                    nominal_time_sec: 0.0,
                    video_flash_sec: f64::NAN,
                    audio_beep_sec: 0.0,
                },
                valid.clone(),
            ],
        ),
        (
            "valid_then_nan_audio",
            vec![
                valid.clone(),
                AvSyncCueSample {
                    label: "nan_a".to_string(),
                    nominal_time_sec: 5.0,
                    video_flash_sec: 5.0,
                    audio_beep_sec: f64::NAN,
                },
            ],
        ),
        (
            "valid_then_inf_video",
            vec![
                valid.clone(),
                AvSyncCueSample {
                    label: "inf_v".to_string(),
                    nominal_time_sec: 5.0,
                    video_flash_sec: f64::INFINITY,
                    audio_beep_sec: 5.0,
                },
            ],
        ),
        (
            "valid_then_inf_audio",
            vec![
                valid,
                AvSyncCueSample {
                    label: "inf_a".to_string(),
                    nominal_time_sec: 5.0,
                    video_flash_sec: 5.0,
                    audio_beep_sec: f64::INFINITY,
                },
            ],
        ),
    ];
    for (label, samples) in cases {
        let report = audit_av_sync_cues(RationalFps::FPS_29_97, &samples);
        assert!(
            !report.all_within_one_frame,
            "[{label}] must fail within_one_frame"
        );
        assert!(!report.drift_free, "[{label}] must fail drift_free");
        assert!(
            !report.max_abs_offset_ms.is_finite(),
            "[{label}] max_abs_offset_ms must be non-finite, got {}",
            report.max_abs_offset_ms
        );
        assert!(
            !report.max_abs_offset_frames.is_finite(),
            "[{label}] max_abs_offset_frames must be non-finite, got {}",
            report.max_abs_offset_frames
        );
    }
}

// =========================================================================
// シナリオ E: セルタイムシートの重複レイヤー ID 検証
// =========================================================================

#[test]
fn scenario_e_cel_timesheet_rejects_duplicate_layer_ids_across_all_entrypoints() {
    let mut dup_sheet = CelTimesheetSpec {
        fps: 24,
        total_frames: 12,
        layers: vec![
            CelSheetLayer {
                id: "layer_dup".to_string(),
                name: "体".to_string(),
                z_order: 1,
                cells: BTreeMap::from([("A".to_string(), "/tmp/body_a.png".to_string())]),
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 4,
                    cell_key: Some("A".to_string()),
                    hold: false,
                }],
            },
            CelSheetLayer {
                id: "layer_dup".to_string(),
                name: "腕".to_string(),
                z_order: 2,
                cells: BTreeMap::from([("A".to_string(), "/tmp/arm_a.png".to_string())]),
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 4,
                    cell_key: Some("A".to_string()),
                    hold: false,
                }],
            },
        ],
    };
    let snapshot_before = dup_sheet.clone();

    assert!(
        matches!(dup_sheet.validate(), Err(TimelineError::InvalidSpec(_))),
        "validate() must reject duplicate layer ids"
    );
    assert!(
        matches!(
            dup_sheet.shift_exposure_start("layer_dup", 0, 1),
            Err(TimelineError::InvalidSpec(_))
        ),
        "shift_exposure_start() must reject duplicate layer ids"
    );
    assert_eq!(
        dup_sheet, snapshot_before,
        "shift failure must leave sheet unchanged"
    );

    assert!(
        matches!(
            dup_sheet.update_cell_image("layer_dup", "A", "/tmp/new.png".to_string()),
            Err(TimelineError::InvalidSpec(_))
        ),
        "update_cell_image() must reject duplicate layer ids"
    );
    assert_eq!(
        dup_sheet, snapshot_before,
        "update_cell_image failure must leave sheet unchanged"
    );

    // 正常ケース（一意な ID）
    let mut valid_sheet = dup_sheet;
    valid_sheet.layers[1].id = "layer_arm".to_string();
    assert!(valid_sheet.validate().is_ok());
    assert!(valid_sheet
        .update_cell_image("layer_arm", "A", "/tmp/arm_b.png".to_string())
        .is_ok());
    assert!(valid_sheet.shift_exposure_start("layer_arm", 0, 2).is_ok());
}
