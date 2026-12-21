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
    AudioMixPreset, AudioSplitEdit, ClipColorAdjustment, ClipPlacementMode, ClipTransform,
    DuckingRule, EffectKind, EffectSpec, SpeedRampSegment, SpeedRampSpec, TimelineClip,
    TimelineRenderPlan, TrackKind, VideoExportSpec,
};

const SAMPLE_RATE: usize = 48_000;
const CHANNELS: usize = 2;
const SEGMENT_FRAMES: usize = SAMPLE_RATE / 2;
const SILENCE_DBFS: f64 = -70.0;
/// 変更前後の書き出しの比較（シナリオ 5）で求める、区間ごとの差の小ささ。
const BEFORE_AFTER_MIN_DIFF_DB: f64 = 60.0;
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
                    SpeedRampSegment::new(1_200, 2_400, 1.5),
                    SpeedRampSegment::new(2_400, 3_400, 0.8),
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

/// 書き出しで符号化する直前の音（48kHz・ステレオ・f32 の交互配置）を取り出す。
///
/// 今の版では、書き出しと同じ FFmpeg の処理を通し、音だけを圧縮せずに受け取る。
fn render_pre_encode_audio(plan: &TimelineRenderPlan, scratch: &ScratchDir) -> Vec<f32> {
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
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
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
        let actual = render_pre_encode_audio(&plan, &scratch);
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
        for line in describe_failures(&diffs, BEFORE_AFTER_MIN_DIFF_DB) {
            failures.push(format!("{}: {line}", variant.key));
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
