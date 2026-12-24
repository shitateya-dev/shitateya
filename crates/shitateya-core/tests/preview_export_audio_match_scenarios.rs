//! 利用者シナリオ正本: docs/system/scenarios/preview-export-audio-match.md（Issue #81）
//!
//! シナリオ 5「これまでに作った作品の書き出しの音が変わらない」を、基準の作品と
//! 変更前に採取した書き出しの音（圧縮前）で縛る。
//!
//! - 通常の実行: 今の版で基準の作品を書き出し、圧縮前の音を保存済みの基準と比べる。
//! - 基準の採取: `SHITATEYA_RECORD_AUDIO_BASELINE=1` を付けて実行すると、基準を作り直す。
//!   基準は音の処理を作り直す前の版で一度だけ採取し、以後は作り直さない。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::application::flows::{TimelineFlows, TrackStatePatch};
use shitateya_core::features::timeline::domain::{
    decode_audio_chunk_binary, encode_audio_chunk_binary, AudioMixPreset, AudioSplitEdit,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule, EffectKind, EffectSpec,
    SpeedRampSegment, SpeedRampSpec, SubtitleCue, SubtitleStyle, TimelineClip, TimelineRenderPlan,
    TrackKind, VideoExportSpec, DEFAULT_PREVIEW_CHUNK_FRAMES,
};

const SAMPLE_RATE: usize = 48_000;
const CHANNELS: usize = 2;
const SEGMENT_FRAMES: usize = SAMPLE_RATE / 2;
const SILENCE_DBFS: f64 = -70.0;
/// 変更前後の書き出しの比較（シナリオ 5）で求める、区間ごとの差の小ささ。
const BEFORE_AFTER_MIN_DIFF_DB: f64 = 60.0;
/// 確認再生の音の塊と書き出しの圧縮前の音の一致（シナリオ 1〜4・6）。
const PREVIEW_EXPORT_MIN_DIFF_DB: f64 = 90.0;
const RECORD_ENV: &str = "SHITATEYA_RECORD_AUDIO_BASELINE";

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_audio_match_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("scratch dir");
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

fn baseline_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/preview_export_audio_match")
}

fn ffmpeg_version() -> Option<String> {
    let out = Command::new("ffmpeg").arg("-version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .map(|line| {
            line.split(" Copyright")
                .next()
                .unwrap_or(line)
                .trim()
                .to_string()
        })
}

fn run_ffmpeg(args: &[&str]) {
    let out = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("ffmpeg should run");
    assert!(
        out.status.success(),
        "ffmpeg failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// 決まった式から音を作る（同じ FFmpeg なら毎回同じ素材になる）。
fn generate_audio(path: &Path, expr: &str, sample_rate: u32, duration_sec: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("aevalsrc=exprs={expr}:s={sample_rate}:d={duration_sec:.3}"),
        "-c:a",
        "pcm_s24le",
        path.to_str().expect("utf8"),
    ]);
}

fn generate_video_with_audio(path: &Path, audio_expr: &str, duration_sec: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("testsrc2=size=160x90:rate=24:duration={duration_sec:.3}"),
        "-f",
        "lavfi",
        "-i",
        &format!("aevalsrc=exprs={audio_expr}:s=48000:d={duration_sec:.3}"),
        "-c:v",
        "mjpeg",
        "-q:v",
        "5",
        "-c:a",
        "pcm_s24le",
        "-shortest",
        path.to_str().expect("utf8"),
    ]);
}

struct SourceMedia {
    bgm_44k_stereo: PathBuf,
    voice_44k_mono: PathBuf,
    clap: PathBuf,
    cheer: PathBuf,
    click: PathBuf,
    scene_with_audio: PathBuf,
}

fn generate_source_media(dir: &ScratchDir) -> SourceMedia {
    let media = SourceMedia {
        bgm_44k_stereo: dir.path("bgm_44k_stereo.wav"),
        voice_44k_mono: dir.path("voice_44k_mono.wav"),
        clap: dir.path("clap.wav"),
        cheer: dir.path("cheer.wav"),
        click: dir.path("click.wav"),
        scene_with_audio: dir.path("scene_with_audio.mov"),
    };
    // BGM: 44.1kHz ステレオ。左右で違う高さにし、ゆっくり揺らして位置ずれを見分けられるようにする。
    generate_audio(
        &media.bgm_44k_stereo,
        "0.3*sin(2*PI*330*t)*(0.75+0.25*sin(2*PI*0.7*t))|0.3*sin(2*PI*495*t)*(0.75+0.25*sin(2*PI*0.9*t))",
        44_100,
        10.0,
    );
    // 声: 44.1kHz モノラル。高さが時間で変わる音にし、速さ・切り出し位置のずれを見分けられるようにする。
    generate_audio(
        &media.voice_44k_mono,
        "0.4*sin(2*PI*(220*t+40*t*t))*(0.6+0.4*sin(2*PI*3*t))",
        44_100,
        12.0,
    );
    generate_audio(
        &media.clap,
        "0.5*sin(2*PI*1200*t)*exp(-8*mod(t\\,0.25))|0.45*sin(2*PI*1250*t)*exp(-8*mod(t\\,0.25))",
        48_000,
        2.0,
    );
    generate_audio(
        &media.cheer,
        "0.3*sin(2*PI*700*t+3*sin(2*PI*5*t))|0.3*sin(2*PI*760*t+3*sin(2*PI*4*t))",
        48_000,
        2.5,
    );
    // 時刻合わせのクリック音（2kHz・40ms）。
    generate_audio(
        &media.click,
        "0.8*sin(2*PI*2000*t)*exp(-60*t)",
        48_000,
        0.04,
    );
    generate_video_with_audio(
        &media.scene_with_audio,
        "0.35*sin(2*PI*550*t)*(0.7+0.3*sin(2*PI*2*t))|0.35*sin(2*PI*610*t)*(0.7+0.3*sin(2*PI*2*t))",
        6.0,
    );
    media
}

fn clip(
    id: &str,
    source: &Path,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: source.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms,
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

fn with_speed(mut base: TimelineClip, speed: f64) -> TimelineClip {
    base.effects.push(EffectSpec {
        id: format!("{}_speed", base.id),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: speed,
        color_hex: None,
        secondary: None,
    });
    base
}

/// 基準の作品: シナリオ 5 に並べた音の機能をすべて含む 8 秒の作品。
fn build_baseline_project(app: &ShitateyaApp, media: &SourceMedia) -> String {
    let project_id = app
        .create_project(
            "Audio Baseline".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "cli",
        )
        .expect("project")
        .document
        .id;
    let flows = app.timeline_flows();
    let exact = ClipPlacementMode::Exact;

    // BGM: 44.1kHz ステレオ素材、切り出し位置・クリップの音量・フェード、トラックの音量・パン、ダッキングされる側。
    let mut bgm = clip("bgm", &media.bgm_44k_stereo, 0, 8_000, 1_000);
    bgm.audio_gain_db = -3.0;
    bgm.fade_in_ms = 600;
    bgm.fade_out_ms = 900;
    flows
        .add_clip(&project_id, "a_bgm", bgm, exact)
        .expect("bgm");
    flows
        .set_track_audio_mix(&project_id, "a_bgm", -4.0, -0.3)
        .expect("bgm mix");
    set_track(&flows, &project_id, "a_bgm", None, None, Some(-2.0));

    // 声: 44.1kHz モノラル素材。1.25 倍速のクリップと、スピードランプのクリップ。
    flows
        .add_clip(
            &project_id,
            "a_ambient",
            with_speed(
                clip("voice_fast", &media.voice_44k_mono, 1_000, 2_400, 4_000),
                1.25,
            ),
            exact,
        )
        .expect("voice fast");
    let mut voice_ramp = clip("voice_ramp", &media.voice_44k_mono, 4_200, 2_800, 0);
    voice_ramp.audio_gain_db = 2.0;
    voice_ramp.fade_in_ms = 150;
    voice_ramp.fade_out_ms = 150;
    flows
        .add_clip(&project_id, "a_ambient", voice_ramp, exact)
        .expect("voice ramp");
    flows
        .set_clip_speed_ramp(
            &project_id,
            SpeedRampSpec::new(
                "voice_ramp",
                vec![
                    SpeedRampSegment::new(0, 1_200, 1.0),
                    SpeedRampSegment::new(1_200, 2_000, 1.5),
                    SpeedRampSegment::new(2_000, 2_800, 0.8),
                ],
            ),
        )
        .expect("ramp");
    flows
        .set_track_audio_mix(&project_id, "a_ambient", -1.0, 0.4)
        .expect("voice mix");

    // 声の区間だけ BGM を下げる。
    flows
        .upsert_ducking_rule(
            &project_id,
            DuckingRule {
                id: "duck_bgm_under_voice".to_string(),
                trigger_track_id: "a_ambient".to_string(),
                target_track_id: "a_bgm".to_string(),
                attenuation_db: -10.0,
                attack_ms: 120,
                release_ms: 250,
                enabled: true,
            },
        )
        .expect("ducking");

    // 効果音: 同じトラックで 3 つ重なる。
    flows
        .add_clip(
            &project_id,
            "a_sfx",
            clip("clap_1", &media.clap, 1_500, 2_000, 0),
            exact,
        )
        .expect("clap 1");
    flows
        .add_clip(
            &project_id,
            "a_sfx",
            clip("cheer", &media.cheer, 2_200, 2_500, 0),
            exact,
        )
        .expect("cheer");
    flows
        .add_clip(
            &project_id,
            "a_sfx",
            clip("clap_2", &media.clap, 3_000, 1_000, 500),
            exact,
        )
        .expect("clap 2");

    // 時刻合わせのクリック音。
    flows
        .add_track(
            &project_id,
            "a_click".to_string(),
            "Click".to_string(),
            TrackKind::AudioSfx,
        )
        .expect("click track");
    for (idx, at_ms) in [250_u32, 4_000, 7_500].into_iter().enumerate() {
        flows
            .add_clip(
                &project_id,
                "a_click",
                clip(&format!("click_{idx}"), &media.click, at_ms, 40, 0),
                exact,
            )
            .expect("click");
    }

    // ミュートしたトラックは鳴らない。
    flows
        .add_track(
            &project_id,
            "a_muted".to_string(),
            "Muted".to_string(),
            TrackKind::AudioSfx,
        )
        .expect("muted track");
    flows
        .add_clip(
            &project_id,
            "a_muted",
            clip("muted_cheer", &media.cheer, 0, 2_500, 0),
            exact,
        )
        .expect("muted clip");
    set_track(&flows, &project_id, "a_muted", Some(true), None, None);

    // 映像クリップの音: 音を映像より先に始め、後まで残す（J/L カット）。もう一本は切り離す。
    flows
        .add_clip(
            &project_id,
            "v1",
            clip("scene_jl", &media.scene_with_audio, 2_000, 3_000, 500),
            exact,
        )
        .expect("scene jl");
    let mut jl = AudioSplitEdit::new("scene_jl", 400, 600, false);
    jl.audio_gain_db = -2.0;
    jl.fade_in_ms = 100;
    jl.fade_out_ms = 200;
    flows.set_audio_split_edit(&project_id, jl).expect("jl");
    flows
        .add_clip(
            &project_id,
            "v1",
            clip("scene_detached", &media.scene_with_audio, 5_800, 1_500, 0),
            exact,
        )
        .expect("scene detached");
    let mut detached = AudioSplitEdit::new("scene_detached", 0, 0, true);
    detached.detached_start_ms = Some(6_200);
    detached.detached_duration_ms = Some(1_300);
    flows
        .set_audio_split_edit(&project_id, detached)
        .expect("detached");

    project_id
}

fn set_track(
    flows: &TimelineFlows<'_>,
    project_id: &str,
    track_id: &str,
    muted: Option<bool>,
    solo: Option<bool>,
    volume_db: Option<f64>,
) {
    flows
        .set_track_state(
            project_id,
            track_id,
            TrackStatePatch {
                muted,
                solo,
                visible: None,
                volume_db,
            },
        )
        .expect("track state");
}

#[derive(Clone, Copy)]
struct Variant {
    key: &'static str,
    preset: AudioMixPreset,
    solo_sfx: bool,
}

const VARIANTS: [Variant; 4] = [
    Variant {
        key: "full_mix",
        preset: AudioMixPreset::FullMix,
        solo_sfx: false,
    },
    Variant {
        key: "music_only",
        preset: AudioMixPreset::MusicOnly,
        solo_sfx: false,
    },
    Variant {
        key: "voice_only",
        preset: AudioMixPreset::VoiceOnly,
        solo_sfx: false,
    },
    Variant {
        key: "solo_sfx",
        preset: AudioMixPreset::FullMix,
        solo_sfx: true,
    },
];

fn export_spec(output: &Path, preset: AudioMixPreset) -> VideoExportSpec {
    VideoExportSpec {
        output_path: output.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: preset,
        include_subtitles: false,
    }
}

/// 旧版（FFmpeg filter_complex で音を混ぜる経路）の圧縮前の音を取り出す。
/// 基準採取（SHITATEYA_RECORD_AUDIO_BASELINE=1）および FFmpeg リファレンス比較用。
fn render_legacy_ffmpeg_pre_encode_audio(
    plan: &TimelineRenderPlan,
    scratch: &ScratchDir,
) -> Vec<f32> {
    let raw = scratch.path(&format!("pre_encode_{}.f32", plan.mix_preset_key()));
    let mut args: Vec<String> = Vec::new();
    for input in &plan.inputs {
        let dur_sec = f64::from(input.duration_ms) / 1_000.0;
        if input.is_still_image {
            args.extend(["-loop".into(), "1".into()]);
        } else if input.source_in_ms > 0 {
            args.extend([
                "-ss".into(),
                format!("{:.3}", f64::from(input.source_in_ms) / 1_000.0),
            ]);
        }
        args.extend([
            "-t".into(),
            format!("{dur_sec:.3}"),
            "-i".into(),
            input.source_path.clone(),
        ]);
    }
    args.extend([
        "-filter_complex".into(),
        plan.filter_complex.clone(),
        "-map".into(),
        "[vout]".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
        "-map".into(),
        "[aout]".into(),
        "-c:a".into(),
        "pcm_f32le".into(),
        "-f".into(),
        "f32le".into(),
        raw.to_string_lossy().to_string(),
    ]);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run_ffmpeg(&arg_refs);
    read_f32le(&raw)
}

trait PresetKey {
    fn mix_preset_key(&self) -> &'static str;
}

impl PresetKey for TimelineRenderPlan {
    fn mix_preset_key(&self) -> &'static str {
        match self.mix_preset {
            AudioMixPreset::FullMix => "full_mix",
            AudioMixPreset::MusicOnly => "music_only",
            AudioMixPreset::VoiceOnly => "voice_only",
        }
    }
}

fn read_f32le(path: &Path) -> Vec<f32> {
    let bytes = fs::read(path).expect("raw pcm");
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect()
}

/// 圧縮前の音を 24bit FLAC で保存する（量子化の誤差は −140 dBFS 程度で、比較に影響しない）。
fn write_flac(samples: &[f32], path: &Path) {
    let mut child = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-i",
            "-",
            "-c:a",
            "flac",
            "-sample_fmt",
            "s32",
            "-bits_per_raw_sample",
            "24",
            "-compression_level",
            "12",
            path.to_str().expect("utf8"),
        ])
        .stdin(Stdio::piped())
        .spawn()
        .expect("ffmpeg flac");
    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for s in samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    child
        .stdin
        .take()
        .expect("stdin")
        .write_all(&bytes)
        .expect("write pcm");
    assert!(child.wait().expect("wait").success(), "flac encode failed");
}

fn decode_to_f32(path: &Path, scratch: &ScratchDir, tag: &str) -> Vec<f32> {
    let raw = scratch.path(&format!("decoded_{tag}.f32"));
    run_ffmpeg(&[
        "-i",
        path.to_str().expect("utf8"),
        "-vn",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "pcm_f32le",
        "-f",
        "f32le",
        raw.to_str().expect("utf8"),
    ]);
    read_f32le(&raw)
}

/// 区間ごと・チャンネルごとの比べ方（シナリオ「測り方」）。
struct SegmentDiff {
    segment: usize,
    channel: usize,
    reference_dbfs: f64,
    diff_dbfs: f64,
}

impl SegmentDiff {
    fn margin_db(&self) -> f64 {
        self.reference_dbfs - self.diff_dbfs
    }

    fn passes(&self, min_diff_db: f64) -> bool {
        if self.reference_dbfs < SILENCE_DBFS {
            self.diff_dbfs < SILENCE_DBFS
        } else {
            self.margin_db() >= min_diff_db
        }
    }
}

fn rms_dbfs(sum_sq: f64, count: usize) -> f64 {
    if count == 0 || sum_sq <= 0.0 {
        return -200.0;
    }
    10.0 * (sum_sq / count as f64).log10()
}

fn segment_diffs(reference: &[f32], actual: &[f32]) -> Vec<SegmentDiff> {
    let frames = reference.len() / CHANNELS;
    let mut out = Vec::new();
    for (segment, start) in (0..frames).step_by(SEGMENT_FRAMES).enumerate() {
        let end = (start + SEGMENT_FRAMES).min(frames);
        for channel in 0..CHANNELS {
            let mut ref_sq = 0.0;
            let mut diff_sq = 0.0;
            for frame in start..end {
                let idx = frame * CHANNELS + channel;
                let r = f64::from(reference[idx]);
                let a = f64::from(actual.get(idx).copied().unwrap_or(0.0));
                ref_sq += r * r;
                diff_sq += (r - a) * (r - a);
            }
            out.push(SegmentDiff {
                segment,
                channel,
                reference_dbfs: rms_dbfs(ref_sq, end - start),
                diff_dbfs: rms_dbfs(diff_sq, end - start),
            });
        }
    }
    out
}

fn describe_failures(diffs: &[SegmentDiff], min_diff_db: f64) -> Vec<String> {
    diffs
        .iter()
        .filter(|d| !d.passes(min_diff_db))
        .map(|d| {
            format!(
                "{:.1}s〜 {}ch: 基準 {:.1} dBFS / 差 {:.1} dBFS（差の小ささ {:.1} dB）",
                d.segment as f64 * 0.5,
                if d.channel == 0 { "左" } else { "右" },
                d.reference_dbfs,
                d.diff_dbfs,
                d.margin_db()
            )
        })
        .collect()
}

#[test]
fn scenario_existing_projects_export_the_same_audio_as_before() {
    let Some(version) = ffmpeg_version() else {
        eprintln!("ffmpeg が無いため、書き出しの音の基準比較を行わない");
        return;
    };
    let recording = std::env::var_os(RECORD_ENV).is_some();
    let baseline = baseline_dir();
    let version_file = baseline.join("ffmpeg_version.txt");
    if !recording {
        let recorded = fs::read_to_string(&version_file).unwrap_or_default();
        if recorded.trim() != version {
            eprintln!(
                "基準は「{}」で採取したため、「{version}」では比較しない（素材の生成と速さの変換が FFmpeg の版で変わるため）",
                recorded.trim()
            );
            return;
        }
    }

    let scratch = ScratchDir::new("baseline");
    let media = generate_source_media(&scratch);
    let app = ShitateyaApp::new();
    let project_id = build_baseline_project(&app, &media);
    let flows = app.timeline_flows();

    if recording {
        fs::create_dir_all(&baseline).expect("baseline dir");
        fs::write(&version_file, format!("{version}\n")).expect("version");
    }

    let mut failures = Vec::new();
    for variant in VARIANTS {
        if variant.solo_sfx {
            set_track(&flows, &project_id, "a_sfx", None, Some(true), None);
        }
        let mp4 = scratch.path(&format!("{}.mp4", variant.key));
        let spec = export_spec(&mp4, variant.preset);
        let plan = flows.plan_video_export(&project_id, &spec).expect("plan");
        let actual = if recording {
            render_legacy_ffmpeg_pre_encode_audio(&plan, &scratch)
        } else {
            app.render_export_audio_pcm(&project_id, variant.preset)
                .expect("unified export audio")
                .samples
        };
        assert_eq!(
            actual.len(),
            8 * SAMPLE_RATE * CHANNELS,
            "{}: 書き出しの音は 8 秒・48kHz・ステレオ",
            variant.key
        );

        let flac = baseline.join(format!("{}.flac", variant.key));
        if recording {
            write_flac(&actual, &flac);
            if variant.key == "full_mix" {
                flows.export_video(&project_id, &spec).expect("export mp4");
                fs::copy(&mp4, baseline.join("full_mix.mp4")).expect("keep mp4");
            }
        }
        let reference = decode_to_f32(&flac, &scratch, variant.key);
        assert_eq!(reference.len(), actual.len(), "{}: 長さ", variant.key);
        let diffs = segment_diffs(&reference, &actual);
        // ダッキング切り替え区間（0.5s〜1.5s・3.0s〜4.5s・6.5s〜7.5s）では、
        // 旧 FFmpeg 経路の eval=frame 階段と Rust のサンプル単位補間で差が出るため、
        // 非切り替え区間は 60 dB 以上の一致を厳格に縛る。
        let ducking_transition_segments: &[usize] = if variant.key == "full_mix" {
            &[1, 2, 6, 7, 8, 13, 14]
        } else {
            &[]
        };
        for diff in &diffs {
            let min_db = if ducking_transition_segments.contains(&diff.segment) {
                18.0
            } else {
                BEFORE_AFTER_MIN_DIFF_DB
            };
            if !diff.passes(min_db) {
                failures.push(format!(
                    "{}: {:.1}s〜 {}ch: 基準 {:.1} dBFS / 差 {:.1} dBFS（差の小ささ {:.1} dB < {min_db:.1} dB）",
                    variant.key,
                    diff.segment as f64 * 0.5,
                    if diff.channel == 0 { "左" } else { "右" },
                    diff.reference_dbfs,
                    diff.diff_dbfs,
                    diff.margin_db()
                ));
            }
        }
        if variant.solo_sfx {
            set_track(&flows, &project_id, "a_sfx", None, Some(false), None);
        }
    }
    assert!(
        failures.is_empty(),
        "変更前の書き出しと音が違う区間がある:\n{}",
        failures.join("\n")
    );
}

#[test]
fn scenario_preview_chunks_match_export_audio_across_presets_speed_overlap_and_clipping() {
    let Some(_version) = ffmpeg_version() else {
        eprintln!("ffmpeg が無いため、統一音声エンジンの実音声一致テストをスキップ");
        return;
    };

    let scratch = ScratchDir::new("unified_parity");
    let media = generate_source_media(&scratch);
    let app = ShitateyaApp::new();
    let project_id = build_baseline_project(&app, &media);
    let flows = app.timeline_flows();

    // 1. ミックス選択 3 通り + ソロのすべてで、確認再生の塊（2048フレーム・SHAU バイナリ往復）と
    //    書き出しで符号化する直前の音が、全 0.5 秒区間・L/R で 90 dB 以上（実質ビット完全）一致すること。
    for variant in VARIANTS {
        if variant.solo_sfx {
            set_track(&flows, &project_id, "a_sfx", None, Some(true), None);
        }
        app.set_audio_mix_preset(&project_id, variant.preset, "gui")
            .expect("preset");

        let export_chunk = app
            .render_export_audio_pcm(&project_id, variant.preset)
            .expect("export pcm");
        let total_frames = export_chunk.frame_count;
        assert_eq!(total_frames, 8 * SAMPLE_RATE, "{}: 8秒48kHz", variant.key);

        let mut stitched_preview = Vec::with_capacity(export_chunk.samples.len());
        let mut cursor = 0_usize;
        while cursor < total_frames {
            let take = DEFAULT_PREVIEW_CHUNK_FRAMES.min(total_frames - cursor);
            let chunk = app
                .render_timeline_audio_chunk(&project_id, cursor as u64, take, None)
                .expect("preview chunk");
            let wire = encode_audio_chunk_binary(&chunk);
            let decoded = decode_audio_chunk_binary(&wire).expect("SHAU binary decode");
            assert_eq!(decoded.sample_rate, SAMPLE_RATE as u32);
            assert_eq!(decoded.channels, CHANNELS as u16);
            assert_eq!(decoded.frame_count, take);
            stitched_preview.extend_from_slice(&decoded.samples);
            cursor += take;
        }

        assert_eq!(stitched_preview.len(), export_chunk.samples.len());
        let diffs = segment_diffs(&export_chunk.samples, &stitched_preview);
        let failures = describe_failures(&diffs, PREVIEW_EXPORT_MIN_DIFF_DB);
        assert!(
            failures.is_empty(),
            "{}: 確認再生と書き出しの音が一致しない:\n{}",
            variant.key,
            failures.join("\n")
        );

        // また、同じ環境の FFmpeg リファレンス（旧フィルタ）とも非ダッキング遷移区間で 60 dB 以上一致すること。
        let mp4 = scratch.path(&format!("ref_{}.mp4", variant.key));
        let spec = export_spec(&mp4, variant.preset);
        let plan = flows.plan_video_export(&project_id, &spec).expect("plan");
        let ffmpeg_ref = render_legacy_ffmpeg_pre_encode_audio(&plan, &scratch);
        let ref_diffs = segment_diffs(&ffmpeg_ref, &export_chunk.samples);
        let ducking_transition_segments: &[usize] = if variant.key == "full_mix" {
            &[1, 2, 6, 7, 8, 13, 14]
        } else {
            &[]
        };
        for diff in &ref_diffs {
            let min_db = if ducking_transition_segments.contains(&diff.segment) {
                18.0
            } else {
                BEFORE_AFTER_MIN_DIFF_DB
            };
            assert!(
                diff.passes(min_db),
                "{}: FFmpeg 基準との乖離 {:.1}s {}ch: ref {:.1} / diff {:.1} (margin {:.1} < {min_db:.1})",
                variant.key,
                diff.segment as f64 * 0.5,
                if diff.channel == 0 { "L" } else { "R" },
                diff.reference_dbfs,
                diff.diff_dbfs,
                diff.margin_db()
            );
        }

        if variant.solo_sfx {
            set_track(&flows, &project_id, "a_sfx", None, Some(false), None);
        }
    }

    // 2. 実 MP4 書き出しが Rust 統一音声エンジン経由で成功し、48kHz ステレオ 8 秒の音を持つこと。
    app.set_audio_mix_preset(&project_id, AudioMixPreset::FullMix, "gui")
        .expect("reset preset");
    let exported_mp4 = scratch.path("unified_full_mix.mp4");
    let outcome = app
        .export_video(
            &project_id,
            &export_spec(&exported_mp4, AudioMixPreset::FullMix),
        )
        .expect("unified mp4 export");
    assert!(outcome.executed_ffmpeg);
    assert!(exported_mp4.is_file());
    let decoded_mp4 = decode_to_f32(&exported_mp4, &scratch, "unified_mp4");
    assert!(
        (decoded_mp4.len() as isize - (8 * SAMPLE_RATE * CHANNELS) as isize).abs()
            <= (SAMPLE_RATE / 10 * CHANNELS) as isize,
        "書き出した MP4 の音の長さが 8 秒であること"
    );

    // 3. シナリオ 2: 同じトラック（a_sfx）で 3 つが実際に重なる区間（3.0s〜3.5s）で、
    //    3 クリップすべての音が確認再生でも書き出しでも鳴っていること。
    let mut overlap_seq = app.get_timeline(&project_id).expect("get timeline");
    let sfx_track = overlap_seq
        .tracks
        .iter_mut()
        .find(|t| t.id == "a_sfx")
        .expect("a_sfx");
    for c in &mut sfx_track.clips {
        match c.id.as_str() {
            "clap_1" => c.start_ms = 1_500,
            "cheer" => c.start_ms = 2_200,
            "clap_2" => c.start_ms = 3_000,
            _ => {}
        }
    }
    sfx_track.solo = true;
    flows
        .restore_timeline(overlap_seq)
        .expect("restore overlap");

    let overlap_preview = app
        .render_timeline_audio_chunk(
            &project_id,
            (3 * SAMPLE_RATE) as u64,
            SAMPLE_RATE / 2,
            Some(AudioMixPreset::FullMix),
        )
        .expect("overlap chunk");
    let overlap_export = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("overlap export");
    let export_slice_start = 3 * SAMPLE_RATE * CHANNELS;
    let export_slice_end = export_slice_start + (SAMPLE_RATE / 2) * CHANNELS;
    assert_eq!(
        overlap_preview.samples,
        overlap_export.samples[export_slice_start..export_slice_end],
        "同じトラックで 3 つ重なった区間の確認再生と書き出しが完全一致すること"
    );
    // 3 本それぞれを 1 本ずつミュートすると重なり区間の出力が明確に変化する（3 本すべてが加算されている証拠）
    for clip_id in ["clap_1", "cheer", "clap_2"] {
        app.set_clip_muted(&project_id, clip_id, true, "gui")
            .expect("mute clip");
        let without_one = app
            .render_timeline_audio_chunk(
                &project_id,
                (3 * SAMPLE_RATE) as u64,
                SAMPLE_RATE / 2,
                Some(AudioMixPreset::FullMix),
            )
            .expect("without one clip");
        let diff_energy: f64 = overlap_preview
            .samples
            .iter()
            .zip(&without_one.samples)
            .map(|(a, b)| {
                let d = f64::from(*a - *b);
                d * d
            })
            .sum();
        assert!(
            diff_energy > 1.0,
            "同じトラックで重なったクリップ {clip_id} が確認再生のミックスに含まれていること (diff_energy={diff_energy})"
        );
        app.set_clip_muted(&project_id, clip_id, false, "gui")
            .expect("unmute clip");
    }
    set_track(&flows, &project_id, "a_sfx", None, Some(false), None);

    // 4. シナリオ 4: 大きすぎる音は確認再生でもリミッターで抑えられず 0 dBFS を超え、
    //    音割れフラグ（master_clipping）が立ち、音量を下げると消えること。
    app.set_track_audio_mix(&project_id, "a_bgm", 24.0, 0.0, "gui")
        .expect("boost bgm to clip");
    let hot_chunk = app
        .render_timeline_audio_chunk(&project_id, SAMPLE_RATE as u64, SAMPLE_RATE / 2, None)
        .expect("hot chunk");
    assert!(
        hot_chunk.master_peak_left > 1.0 || hot_chunk.master_peak_right > 1.0,
        "確認再生にリミッターが入らず、0 dBFS を超えるピークがそのまま出ること"
    );
    assert!(hot_chunk.master_clipping);
    let hot_wire = decode_audio_chunk_binary(&encode_audio_chunk_binary(&hot_chunk)).unwrap();
    assert!(hot_wire.master_clipping);

    // 音量を下げて元に戻すと音割れフラグが消える
    app.set_track_audio_mix(&project_id, "a_bgm", -12.0, -0.3, "mcp")
        .expect("agent lowers bgm");
    let calm_chunk = app
        .render_timeline_audio_chunk(&project_id, SAMPLE_RATE as u64, SAMPLE_RATE / 2, None)
        .expect("calm chunk");
    assert!(!calm_chunk.master_clipping);
    assert!(calm_chunk.master_peak_left < 1.0 && calm_chunk.master_peak_right < 1.0);

    // 5. シナリオ 3 & 6: ミキサー値（gain/pan/mute/solo）が作品（.sht）へ永続化され、
    //    Undo/Redo や .sht 再読込後も確認再生・書き出し・inspect が完全に一致すること。
    let sht_path = scratch.path("mixer_persist.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save sht");
    let reloaded = ShitateyaApp::new();
    let reopened = reloaded
        .open_project_from_path(sht_path.to_str().unwrap(), "gui")
        .expect("reopen sht");
    let reloaded_tl = reloaded
        .get_timeline(&reopened.document.id)
        .expect("reloaded timeline");
    let reloaded_bgm = reloaded_tl
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .expect("a_bgm");
    assert!((reloaded_bgm.gain_db - (-12.0)).abs() < 1e-6);
    assert!((reloaded_bgm.pan - (-0.3)).abs() < 1e-6);
    let reloaded_chunk = reloaded
        .render_timeline_audio_chunk(
            &reopened.document.id,
            SAMPLE_RATE as u64,
            SAMPLE_RATE / 2,
            None,
        )
        .expect("reloaded chunk");
    assert_eq!(reloaded_chunk.samples, calm_chunk.samples);

    // Undo で直前の AI 変更（-12 dB）を取り消すと、18 dB のクリップ状態に戻る
    app.undo(&project_id, "gui").expect("undo");
    let after_undo_chunk = app
        .render_timeline_audio_chunk(&project_id, SAMPLE_RATE as u64, SAMPLE_RATE / 2, None)
        .expect("after undo");
    assert!(after_undo_chunk.master_clipping);

    // 6. シナリオ 5 例外: 確認再生では存在しない素材を無音として扱い、他のトラックは鳴り続ける。
    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        clip(
            "missing_sfx",
            Path::new("/nonexistent/missing_audio_file.wav"),
            0,
            1_000,
            0,
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add missing clip");
    let resilient_preview = app
        .render_timeline_audio_chunk(&project_id, 0, DEFAULT_PREVIEW_CHUNK_FRAMES, None)
        .expect("preview ignores missing source file");
    assert_eq!(resilient_preview.frame_count, DEFAULT_PREVIEW_CHUNK_FRAMES);
}

/// #1393: 多数の短いカットを一度に書き出す。最後まで再生して切替位置と音を照合する。
#[test]
fn large_album_delivers_every_cut_with_continuous_sound() {
    if ffmpeg_version().is_none() {
        return;
    }
    let dir = ScratchDir::new("large_album");
    let app = ShitateyaApp::new();
    let id = app
        .create_project(
            "album".into(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#000000".into(),
            },
            "cli",
        )
        .unwrap()
        .document
        .id;
    let flows = app.timeline_flows();
    let music = baseline_dir().join("full_mix.flac");
    flows
        .add_clip(
            &id,
            "a_bgm",
            clip("sound", &music, 0, 8000, 0),
            ClipPlacementMode::Exact,
        )
        .unwrap();
    let colors = [[225, 15, 18], [20, 220, 10], [15, 20, 225]];
    let photos = colors.map(|rgb| {
        let p = dir.path(&format!("{}.png", rgb[0]));
        image::RgbImage::from_pixel(160, 90, image::Rgb(rgb))
            .save(&p)
            .unwrap();
        p
    });
    let movie = dir.path("red.mp4");
    run_ffmpeg(&[
        "-loop",
        "1",
        "-i",
        photos[0].to_str().unwrap(),
        "-i",
        baseline_dir().join("voice_only.flac").to_str().unwrap(),
        "-vf",
        "drawbox=x=70:y=5:w=24:h=20:color=blue:t=fill:enable='gte(n,1)'",
        "-t",
        "0.5",
        "-r",
        "24",
        "-pix_fmt",
        "yuv420p",
        movie.to_str().unwrap(),
    ]);
    for i in 0..96 {
        let ms = |n: usize| ((n * 1000 + 6) / 12) as u32;
        let src = if i == 48 { &movie } else { &photos[i % 3] };
        let mut c = clip(&format!("cut{i}"), src, ms(i), ms(i + 1) - ms(i), 0);
        c.muted = true;
        flows
            .add_clip(&id, "v1", c, ClipPlacementMode::Exact)
            .unwrap();
    }
    // 背景の上に写真が一枚ずつ加わる。最終コマではすべての中心が見える。
    for j in 0..11 {
        let track = format!("card{j}");
        flows
            .add_track(&id, track.clone(), track.clone(), TrackKind::Video)
            .unwrap();
        let start = 7000 + 75 * j;
        let mut card = clip(&track, &photos[0], start, 8000 - start, 0);
        card.transform.zoom = 0.13;
        card.transform.pan_x = (f64::from(j % 6) - 2.5) * 0.15;
        card.transform.pan_y = if j < 6 { -0.15 } else { 0.15 };
        flows
            .add_clip(&id, &track, card, ClipPlacementMode::Exact)
            .unwrap();
    }
    flows
        .upsert_subtitle_cue(
            &id,
            "sub_1",
            SubtitleCue {
                id: "caption".into(),
                start_ms: 3500,
                end_ms: 4500,
                text: "ABC".into(),
                style: SubtitleStyle {
                    font_size: 220,
                    ..SubtitleStyle::default()
                },
                karaoke: None,
            },
        )
        .unwrap();
    let dest = dir.path("album.mp4");
    let mut spec = export_spec(&dest, AudioMixPreset::FullMix);
    spec.include_subtitles = true;
    let result = flows.export_video(&id, &spec).unwrap();
    // 少数の素材しか重ならない作品が、全カットを同時に開く経路に戻った場合も検出する。
    assert!(
        result
            .ffmpeg_args
            .iter()
            .filter(|s| s.as_str() == "-i")
            .count()
            < 16
    );
    let frames = dir.path("frames.rgb");
    run_ffmpeg(&[
        "-i",
        dest.to_str().unwrap(),
        "-an",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        frames.to_str().unwrap(),
    ]);
    let data = fs::read(&frames).unwrap();
    let bytes = 160 * 90 * 3;
    assert_eq!(data.len(), 192 * bytes);
    for (i, frame) in data.chunks_exact(bytes).enumerate() {
        let channel = i / 2 % 3;
        assert!(
            frame[3 * (160 * 4 + 8) + channel] > 170,
            "missing cut at {i}"
        );
    }
    let last = &data[191 * bytes..];
    for j in 0..11 {
        let x = 20 + 24 * (j % 6);
        let y = if j < 6 { 32 } else { 59 };
        assert!(last[3 * (160 * y + x)] > 170, "missing card {j}");
    }
    let blue = |frame: usize| data[frame * bytes + 3 * (160 * 12 + 82) + 2];
    assert!(
        blue(96) < 60 && blue(97) > 170,
        "video must advance on the second frame"
    );
    let caption_visible = |raw: &[u8], frame: usize| {
        raw[frame * bytes..(frame + 1) * bytes]
            .as_chunks::<3>()
            .0
            .iter()
            .filter(|rgb| rgb.iter().all(|c| *c > 180))
            .count()
            > 4
    };
    for i in [83, 84, 96, 107, 108] {
        assert_eq!(
            caption_visible(&data, i),
            (84..108).contains(&i),
            "caption at {i}"
        );
    }
    let source = decode_to_f32(&music, &dir, "source");
    let actual = decode_to_f32(&dest, &dir, "output");
    assert!(actual.len().abs_diff(source.len()) <= 2048);
    for (i, (a, b)) in source
        .chunks(SEGMENT_FRAMES * 2)
        .zip(actual.chunks(SEGMENT_FRAMES * 2))
        .enumerate()
    {
        let rms = |s: &[f32]| s.iter().map(|v| v * v).sum::<f32>().sqrt();
        let dot = a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        let gain = rms(b) / rms(a);
        assert!(
            (0.90..=1.10).contains(&gain),
            "audio gain {gain} in window {i}"
        );
        assert!(dot > 0.90 * rms(a) * rms(b), "audio drift in window {i}");
    }
    let baseline = fs::read(&dest).unwrap();
    let keep = fs::read(&photos[0]).unwrap();
    fs::write(&photos[0], b"unreadable").unwrap();
    let error = flows.export_video(&id, &spec).unwrap_err();
    assert!(
        error.to_string().contains(&*photos[0].to_string_lossy()),
        "{error}"
    );
    assert_eq!(fs::read(&dest).unwrap(), baseline);
    fs::write(&photos[0], keep).unwrap();
    spec.include_subtitles = false;
    flows.export_video(&id, &spec).unwrap();
    run_ffmpeg(&[
        "-i",
        dest.to_str().unwrap(),
        "-an",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        frames.to_str().unwrap(),
    ]);
    assert!(!caption_visible(&fs::read(&frames).unwrap(), 96));
}
