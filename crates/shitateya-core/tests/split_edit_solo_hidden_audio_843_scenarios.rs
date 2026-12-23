use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::application::ports::TimelineRepositoryPort;
use shitateya_core::features::timeline::domain::audio_mix::{
    AudioMixPlan, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, AudioSplitEdit, ClipColorAdjustment, ClipTransform, TimelineClip,
    TimelineSequence, TimelineTrack, TrackKind, VideoExportSpec,
};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_split_edit_solo_843_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_sine_wav(path: &Path, freq_hz: f32, duration_ms: u32, amplitude: f32) {
    let sample_rate = AUDIO_SAMPLE_RATE;
    let frames = (u64::from(sample_rate) * u64::from(duration_ms) / 1_000) as usize;
    let channels: u16 = 2;
    let bits_per_sample: u16 = 16;
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample / 8);
    let block_align = channels * (bits_per_sample / 8);
    let data_bytes = (frames * usize::from(block_align)) as u32;

    let mut bytes = Vec::with_capacity(44 + data_bytes as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes()); // PCM
    bytes.extend_from_slice(&channels.to_le_bytes());
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    bytes.extend_from_slice(&byte_rate.to_le_bytes());
    bytes.extend_from_slice(&block_align.to_le_bytes());
    bytes.extend_from_slice(&bits_per_sample.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..frames {
        let t = i as f32 / sample_rate as f32;
        let sample = (2.0 * std::f32::consts::PI * freq_hz * t).sin() * amplitude;
        let pcm = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
        bytes.extend_from_slice(&pcm.to_le_bytes());
        bytes.extend_from_slice(&pcm.to_le_bytes());
    }
    fs::write(path, bytes).expect("write wav");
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

fn split_clip_ids(seq: &TimelineSequence, preset: AudioMixPreset) -> Vec<String> {
    let mix = AudioMixPlan::from_sequence(seq, preset);
    mix.tracks
        .iter()
        .find(|t| t.track_id == "a_split_edits")
        .map(|t| t.clips.iter().map(|c| c.clip_id.clone()).collect())
        .unwrap_or_default()
}

fn export_split_clip_ids(
    flows: &TimelineFlows<'_>,
    project_id: &str,
    preset: AudioMixPreset,
) -> Vec<String> {
    let spec = VideoExportSpec {
        output_path: "/tmp/unused_843.mp4".to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: preset,
        include_subtitles: false,
    };
    let plan = flows.plan_video_export(project_id, &spec).expect("plan");
    plan.audio_tracks
        .iter()
        .find(|t| t.track_id == "a_split_edits")
        .map(|t| t.clips.iter().map(|c| c.clip_id.clone()).collect())
        .unwrap_or_default()
}

fn audible_track_ids_in_plan(seq: &TimelineSequence, preset: AudioMixPreset) -> Vec<String> {
    AudioMixPlan::from_sequence(seq, preset)
        .tracks
        .into_iter()
        .map(|t| t.track_id)
        .collect()
}

fn set_track(
    seq: &mut TimelineSequence,
    track_id: &str,
    visible: Option<bool>,
    muted: Option<bool>,
    solo: Option<bool>,
) {
    let track = seq
        .tracks
        .iter_mut()
        .find(|t| t.id == track_id)
        .expect("track exists");
    if let Some(v) = visible {
        track.visible = v;
    }
    if let Some(m) = muted {
        track.muted = m;
    }
    if let Some(s) = solo {
        track.solo = s;
    }
}

#[test]
fn scenario_split_edit_audio_respects_solo_and_hidden_video_track_rules() {
    let ws = ScratchDir::new("solo_hidden");
    let attached_wav = ws.path("attached_440hz.wav");
    let detached_wav = ws.path("detached_660hz.wav");
    let bgm_wav = ws.path("bgm_220hz.wav");
    let dummy_v1 = ws.path("clip_v1.mp4");
    let dummy_v2 = ws.path("clip_v2.mp4");
    write_sine_wav(&attached_wav, 440.0, 2_000, 0.5);
    write_sine_wav(&detached_wav, 660.0, 2_000, 0.5);
    write_sine_wav(&bgm_wav, 220.0, 2_000, 0.4);
    fs::write(&dummy_v1, b"stub").expect("stub");
    fs::write(&dummy_v2, b"stub").expect("stub");

    let mut base_seq = TimelineSequence::default_studio_layout("proj_843".to_string(), 160, 90, 24);
    if !base_seq.tracks.iter().any(|t| t.id == "v2") {
        base_seq.tracks.push(TimelineTrack {
            id: "v2".to_string(),
            name: "V2".to_string(),
            kind: TrackKind::Video,
            clips: Vec::new(),
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            gain_db: 0.0,
            pan: 0.0,
            default_fit_mode: None,
            default_subtitle_style: None,
            subtitle_cues: Vec::new(),
        });
    }

    let v1_attached = make_clip("clip_jl", "Dialogue JL", &dummy_v1, 500, 1_000);
    let v1_detached = make_clip("clip_det", "Detached Audio", &dummy_v1, 500, 1_000);
    let v2_clip = make_clip("clip_v2", "Overlay V2", &dummy_v2, 0, 1_500);
    let bgm_clip = make_clip("clip_bgm", "BGM", &bgm_wav, 0, 2_000);

    base_seq
        .tracks
        .iter_mut()
        .find(|t| t.id == "v1")
        .unwrap()
        .clips
        .extend([v1_attached, v1_detached]);
    base_seq
        .tracks
        .iter_mut()
        .find(|t| t.id == "v2")
        .unwrap()
        .clips
        .push(v2_clip);
    base_seq
        .tracks
        .iter_mut()
        .find(|t| t.id == "a_bgm")
        .unwrap()
        .clips
        .push(bgm_clip);

    let mut edit_jl = AudioSplitEdit::new("clip_jl", 200, 300, false);
    edit_jl.audio_source_path = Some(attached_wav.to_string_lossy().to_string());
    let mut edit_det = AudioSplitEdit::new("clip_det", 0, 0, true);
    edit_det.detached_start_ms = Some(200);
    edit_det.detached_duration_ms = Some(1_200);
    edit_det.audio_source_path = Some(detached_wav.to_string_lossy().to_string());
    base_seq.audio_split_edits = vec![edit_jl, edit_det];

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let eval_case = |label: &str,
                     seq: &TimelineSequence,
                     preset: AudioMixPreset|
     -> (Vec<String>, Vec<String>, Vec<String>) {
        let mut s = seq.clone();
        s.project_id = format!("proj_843_{label}");
        flows
            .initialize_timeline(s.project_id.clone(), 160, 90, 24)
            .expect("init");
        repo.save(s.clone()).expect("save");
        let mix_splits = split_clip_ids(&s, preset);
        let export_splits = export_split_clip_ids(&flows, &s.project_id, preset);
        let tracks = audible_track_ids_in_plan(&s, preset);
        println!(
            "CASE {label}: mix_splits={mix_splits:?} export_splits={export_splits:?} tracks={tracks:?}"
        );
        (mix_splits, export_splits, tracks)
    };

    // Collect all cases first so every measured result is printed even when TDD BEFORE fails.
    let (base_mix, base_exp, _) = eval_case("baseline", &base_seq, AudioMixPreset::FullMix);

    let mut solo_bgm = base_seq.clone();
    set_track(&mut solo_bgm, "a_bgm", None, None, Some(true));
    let (mix_sbgm, exp_sbgm, tracks_sbgm) =
        eval_case("solo_bgm", &solo_bgm, AudioMixPreset::FullMix);

    let mut solo_v2 = base_seq.clone();
    set_track(&mut solo_v2, "v2", None, None, Some(true));
    let (mix_sv2, exp_sv2, _) = eval_case("solo_v2", &solo_v2, AudioMixPreset::FullMix);

    let mut hide_v1 = base_seq.clone();
    set_track(&mut hide_v1, "v1", Some(false), None, None);
    let (mix_hide, exp_hide, _) = eval_case("hide_v1", &hide_v1, AudioMixPreset::FullMix);

    let mut mute_v1 = base_seq.clone();
    set_track(&mut mute_v1, "v1", None, Some(true), None);
    let (mix_mute, exp_mute, _) = eval_case("mute_v1", &mute_v1, AudioMixPreset::FullMix);

    let mut solo_v1 = base_seq.clone();
    set_track(&mut solo_v1, "v1", None, None, Some(true));
    let (mix_sv1, exp_sv1, tracks_sv1) = eval_case("solo_v1", &solo_v1, AudioMixPreset::FullMix);

    let mut solo_hidden_v1 = base_seq.clone();
    set_track(&mut solo_hidden_v1, "v1", Some(false), None, Some(true));
    let (mix_shv1, exp_shv1, tracks_shv1) =
        eval_case("solo_hidden_v1", &solo_hidden_v1, AudioMixPreset::FullMix);

    let mut clip_muted = base_seq.clone();
    for clip in &mut clip_muted
        .tracks
        .iter_mut()
        .find(|t| t.id == "v1")
        .unwrap()
        .clips
    {
        clip.muted = true;
    }
    let (mix_cm, exp_cm, _) = eval_case("clip_muted", &clip_muted, AudioMixPreset::FullMix);

    let (mix_mo, exp_mo, _) = eval_case("music_only", &base_seq, AudioMixPreset::MusicOnly);

    // Baseline: both attached J/L and detached split edits are audible.
    assert_eq!(
        base_mix,
        vec!["clip_det_split_audio", "clip_jl_split_audio"]
    );
    assert_eq!(base_exp, base_mix);

    // Case 1 & 2: Soloing a_bgm must silence BOTH attached J/L-cut and detached split audio.
    assert_eq!(tracks_sbgm, vec!["a_bgm"]);
    assert!(
        mix_sbgm.is_empty() && exp_sbgm.is_empty(),
        "Soloing a_bgm must silence attached J/L-cut and detached split edits: mix={mix_sbgm:?}, export={exp_sbgm:?}"
    );

    // Case 3: Soloing v2 must silence v1's attached J/L-cut and detached split audio.
    assert!(
        mix_sv2.is_empty() && exp_sv2.is_empty(),
        "Soloing v2 must silence v1 split edits: mix={mix_sv2:?}, export={exp_sv2:?}"
    );

    // Case 4: Hiding v1 (no solo) must silence attached J/L-cut while keeping detached split audio.
    assert_eq!(
        mix_hide,
        vec!["clip_det_split_audio"],
        "Hiding v1 must drop attached J/L-cut and keep detached split audio"
    );
    assert_eq!(exp_hide, mix_hide);

    // Case 4b: Muting v1 (no solo) preserves existing rule (drops attached, keeps detached).
    assert_eq!(mix_mute, vec!["clip_det_split_audio"]);
    assert_eq!(exp_mute, mix_mute);

    // Case 5: Soloing v1 keeps BOTH v1's attached J/L-cut and detached split audio, silences a_bgm.
    assert_eq!(mix_sv1, vec!["clip_det_split_audio", "clip_jl_split_audio"]);
    assert_eq!(exp_sv1, mix_sv1);
    assert!(!tracks_sv1.iter().any(|id| id == "a_bgm"));

    // Case 5b: Soloing a hidden v1 blocks attached J/L-cut while keeping detached split audio,
    // and still silences non-soloed a_bgm.
    assert_eq!(
        mix_shv1,
        vec!["clip_det_split_audio"],
        "Hidden soloed v1 must block attached J/L-cut while keeping detached split audio"
    );
    assert_eq!(exp_shv1, mix_shv1);
    assert!(!tracks_shv1.iter().any(|id| id == "a_bgm"));

    // Case 6a: Clip mute silences both attached and detached split audio.
    assert!(mix_cm.is_empty() && exp_cm.is_empty());

    // Case 6b: MusicOnly excludes all split edits.
    assert!(mix_mo.is_empty() && exp_mo.is_empty());

    // Keep unused constant sanity check tied to unified audio format.
    assert_eq!(AUDIO_CHANNELS, 2);
}
