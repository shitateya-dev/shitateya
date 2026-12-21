//! 利用者シナリオ:
//! - Issue #113: 端末・エージェントから使い方を確かめ、説明どおりの指定で操作する
//!   (`docs/system/scenarios/cli-help-and-argument-names.md`)
//! - Issue #145: 同梱や個別設定の動画処理機能を使って書き出しできる環境で
//!   `shitateya cli info` が利用可否を正しく返す (`docs/system/scenarios/bundled-ffmpeg-sidecar.md`)

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::Value;
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_cli_scenario_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("temp dir created");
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

fn shitateya_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_shitateya"))
}

fn run_shitateya(workdir: &Path, args: &[&str]) -> Output {
    Command::new(shitateya_bin())
        .current_dir(workdir)
        .args(args)
        .output()
        .expect("shitateya binary executes")
}

fn run_shitateya_with_stdin(workdir: &Path, args: &[&str], stdin_body: &str) -> Output {
    let mut child = Command::new(shitateya_bin())
        .current_dir(workdir)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("shitateya binary spawns");
    child
        .stdin
        .as_mut()
        .expect("stdin piped")
        .write_all(stdin_body.as_bytes())
        .expect("stdin written");
    child.wait_with_output().expect("shitateya finishes")
}

fn list_entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read_dir")
        .map(|entry| {
            entry
                .expect("dir entry")
                .file_name()
                .to_string_lossy()
                .to_string()
        })
        .collect();
    names.sort();
    names
}

fn generate_split_black_white_png(ffmpeg_bin: &Path, out_path: &Path) {
    let out = Command::new(ffmpeg_bin)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=100x100:d=1",
            "-f",
            "lavfi",
            "-i",
            "color=c=white:s=100x100:d=1",
            "-filter_complex",
            "[0:v]format=rgb24[l];[1:v]format=rgb24[r];[l][r]hstack=inputs=2",
            "-frames:v",
            "1",
            out_path.to_str().expect("utf8 png path"),
        ])
        .output()
        .expect("ffmpeg generates split image");
    assert!(
        out.status.success(),
        "ffmpeg split image failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn generate_sample_video(ffmpeg_bin: &Path, out_path: &Path) {
    let out = Command::new(ffmpeg_bin)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=#2266cc:s=160x90:r=24:d=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "ultrafast",
            out_path.to_str().expect("utf8 video path"),
        ])
        .output()
        .expect("ffmpeg generates sample video");
    assert!(
        out.status.success(),
        "ffmpeg sample video failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn read_rgb_pixel(ffmpeg_bin: &Path, image_path: &Path, x: u32, y: u32) -> [u8; 3] {
    let out = Command::new(ffmpeg_bin)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            image_path.to_str().expect("utf8 image path"),
            "-frames:v",
            "1",
            "-vf",
            &format!("crop=1:1:{x}:{y}"),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ])
        .output()
        .expect("ffmpeg reads pixel");
    assert!(
        out.status.success() && out.stdout.len() >= 3,
        "ffmpeg pixel read failed at ({x},{y}) for {}: {}",
        image_path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    [out.stdout[0], out.stdout[1], out.stdout[2]]
}

fn stage_shitateya_binary(target_dir: &Path) -> PathBuf {
    fs::create_dir_all(target_dir).expect("stage dir created");
    let src = shitateya_bin();
    let exe_name = src.file_name().expect("binary filename");
    let staged = target_dir.join(exe_name);
    if fs::hard_link(&src, &staged).is_err() {
        fs::copy(&src, &staged).expect("binary copied");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staged, fs::Permissions::from_mode(0o755));
    }
    staged
}

fn link_or_copy_binary(src: &Path, dst: &Path) {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).expect("parent dir created");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(src, dst).expect("symlink created");
    }
    #[cfg(not(unix))]
    {
        fs::copy(src, dst).expect("binary copied");
    }
}

#[test]
fn cli_help_does_not_create_files_and_blur_accepts_documented_argument_name() {
    let workdir = TempDir::new("cli_help_blur_work");
    let assets_dir = TempDir::new("cli_help_blur_assets");

    // 維持すべき状態: 引数無しの `shitateya cli` と `shitateya cli --help` は全体の使い方を表示する
    for args in [&["cli"][..], &["cli", "--help"][..]] {
        let out = run_shitateya(&workdir.root, args);
        assert_eq!(out.status.code(), Some(0), "{args:?} must exit 0");
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains("CLI subcommands:") && stdout.contains("shitateya cli init"),
            "{args:?} must show overall CLI usage, got: {stdout}"
        );
        assert!(list_entries(&workdir.root).is_empty());
    }

    // 1. `shitateya cli init --help` で使い方を表示し、作業場所にファイルを作らない
    let init_help = run_shitateya(&workdir.root, &["cli", "init", "--help"]);
    assert_eq!(
        init_help.status.code(),
        Some(0),
        "cli init --help stderr: {}",
        String::from_utf8_lossy(&init_help.stderr)
    );
    let init_help_stdout = String::from_utf8_lossy(&init_help.stdout).to_string();
    for expected in ["<project.sht>", "--name", "--width", "--height", "--fps"] {
        assert!(
            init_help_stdout.contains(expected),
            "cli init --help must mention '{expected}', got: {init_help_stdout}"
        );
    }
    assert!(
        list_entries(&workdir.root).is_empty(),
        "cli init --help must not create any file, found: {:?}",
        list_entries(&workdir.root)
    );

    // 2. `shitateya cli init -h` でも同じ使い方を表示し、ファイルは増えない
    let init_h = run_shitateya(&workdir.root, &["cli", "init", "-h"]);
    assert_eq!(init_h.status.code(), Some(0));
    assert_eq!(String::from_utf8_lossy(&init_h.stdout), init_help_stdout);
    assert!(list_entries(&workdir.root).is_empty());

    // 3. 他の命令でも `--help` はその命令の使い方を表示して終了ステータス 0、ファイルを作らない
    let other_helps: &[(&[&str], &[&str])] = &[
        (
            &["cli", "export-video", "--help"],
            &["export-video", "<project.sht>", "<output.mp4>"],
        ),
        (
            &["cli", "apply", "--help"],
            &["apply", "<project.sht>", "<operation>"],
        ),
        (
            &["cli", "render-frame", "demo.sht", "--help"],
            &["render-frame", "<project.sht>", "<time_ms>", "<output.png>"],
        ),
        (
            &["cli", "export-image", "--help"],
            &["export-image", "<project.sht>", "<output_path>"],
        ),
        (
            &["cli", "export-psd", "--help"],
            &["export-psd", "<project.sht>", "<output.psd>"],
        ),
        (&["cli", "inspect", "--help"], &["inspect", "<project.sht>"]),
        (&["cli", "info", "--help"], &["shitateya cli info"]),
        (&["cli", "tools", "--help"], &["shitateya cli tools"]),
    ];
    for (args, expected_tokens) in other_helps {
        let out = run_shitateya(&workdir.root, args);
        assert_eq!(
            out.status.code(),
            Some(0),
            "{args:?} must exit 0, stderr: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        for token in *expected_tokens {
            assert!(
                stdout.contains(token),
                "{args:?} usage must mention '{token}', got: {stdout}"
            );
        }
        assert!(
            list_entries(&workdir.root).is_empty(),
            "{args:?} must not create any file, found: {:?}",
            list_entries(&workdir.root)
        );
    }

    // 迷い・失敗: 作品の置き場所を書き忘れて `shitateya cli init --name 旅行` と打つ
    let missing_path = run_shitateya(&workdir.root, &["cli", "init", "--name", "旅行"]);
    assert_eq!(
        missing_path.status.code(),
        Some(2),
        "cli init --name 旅行 must exit 2, stdout: {}, stderr: {}",
        String::from_utf8_lossy(&missing_path.stdout),
        String::from_utf8_lossy(&missing_path.stderr)
    );
    let missing_stderr = String::from_utf8_lossy(&missing_path.stderr);
    assert!(
        missing_stderr.contains("<project.sht>") && missing_stderr.contains("Usage:"),
        "missing project path error must include usage, got: {missing_stderr}"
    );
    assert!(
        list_entries(&workdir.root).is_empty(),
        "cli init --name 旅行 must not create '--name', found: {:?}",
        list_entries(&workdir.root)
    );

    // 他の命令でも置き場所の位置に `-` で始まる語が来たらファイルを作らず終了ステータス 2
    for bad_args in [
        &["cli", "inspect", "--unknown"][..],
        &["cli", "export-image", "demo.sht", "--format", "png"][..],
        &["cli", "export-video", "demo.sht", "--quality", "draft"][..],
        &["cli", "render-frame", "demo.sht", "0", "--max-width", "640"][..],
        &["cli", "export-psd", "demo.sht", "--out"][..],
    ] {
        let out = run_shitateya(&workdir.root, bad_args);
        assert_eq!(
            out.status.code(),
            Some(2),
            "{bad_args:?} must exit 2, stderr: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            list_entries(&workdir.root).is_empty(),
            "{bad_args:?} must not create files, found: {:?}",
            list_entries(&workdir.root)
        );
    }

    // 4. 利用者が `shitateya cli init demo.sht --width 200 --height 100` で作品を作る
    let init_ok = run_shitateya(
        &workdir.root,
        &[
            "cli", "init", "demo.sht", "--width", "200", "--height", "100",
        ],
    );
    assert_eq!(
        init_ok.status.code(),
        Some(0),
        "cli init demo.sht failed: {}",
        String::from_utf8_lossy(&init_ok.stderr)
    );
    assert_eq!(list_entries(&workdir.root), vec!["demo.sht".to_string()]);

    // 7. 道具の一覧（`shitateya cli tools`）で、ぼかし（`radius` / `blur_radius`）と影（`blur_radius`）に
    //    どの種類の効果で使う名前かが説明として書かれている
    let tools_out = run_shitateya(&workdir.root, &["cli", "tools"]);
    assert_eq!(tools_out.status.code(), Some(0));
    let tools: Vec<Value> =
        serde_json::from_slice(&tools_out.stdout).expect("cli tools returns JSON array");
    let add_effect_tool = tools
        .iter()
        .find(|t| t["name"] == "add_layer_effect")
        .expect("add_layer_effect listed in cli tools");
    let effect_props = &add_effect_tool["input_schema"]["properties"];
    let radius_desc = effect_props["radius"]["description"]
        .as_str()
        .expect("radius has description");
    let blur_radius_desc = effect_props["blur_radius"]["description"]
        .as_str()
        .expect("blur_radius has description");
    assert!(
        radius_desc.contains("blur") && radius_desc.contains("blur_radius"),
        "radius description must explain blur usage and blur_radius alias: {radius_desc}"
    );
    assert!(
        blur_radius_desc.contains("drop_shadow") && blur_radius_desc.contains("blur"),
        "blur_radius description must explain both drop_shadow and blur usage: {blur_radius_desc}"
    );

    // FFmpeg で中立な 200x100 PNG（左半分が黒、右半分が白）を作る
    let Ok(ffmpeg) = resolve_media_binary(MediaBinary::Ffmpeg) else {
        eprintln!("SKIPPED pixel blur check: ffmpeg not available on host");
        return;
    };
    let split_png = assets_dir.path("split_bw.png");
    generate_split_black_white_png(&ffmpeg.path, &split_png);
    let raw_left = read_rgb_pixel(&ffmpeg.path, &split_png, 98, 50);
    let raw_right = read_rgb_pixel(&ffmpeg.path, &split_png, 102, 50);
    assert!(
        raw_left.iter().all(|&c| c <= 5),
        "unblurred left pixel must be black, got {raw_left:?}"
    );
    assert!(
        raw_right.iter().all(|&c| c >= 250),
        "unblurred right pixel must be white, got {raw_right:?}"
    );

    // 5a. 写真を一枚のレイヤーとして足す（維持すべき状態: `apply ... -` の標準入力読み込み）
    let add_layer_payload = serde_json::json!({
        "name": "Split",
        "kind": "image",
        "source_path": split_png.to_string_lossy(),
    })
    .to_string();
    let added = run_shitateya_with_stdin(
        &workdir.root,
        &["cli", "apply", "demo.sht", "add_layer", "-"],
        &add_layer_payload,
    );
    assert_eq!(
        added.status.code(),
        Some(0),
        "cli apply add_layer via stdin '-' failed: {}",
        String::from_utf8_lossy(&added.stderr)
    );
    let added_json: Value = serde_json::from_slice(&added.stdout).expect("add_layer JSON");
    let layer_id = added_json["added_layer_id"]
        .as_str()
        .expect("added_layer_id")
        .to_string();

    // 迷い・失敗: ぼかしの強さを説明に無い名前（`amount`）で指定してしまう
    let before_sht_bytes = fs::read(workdir.path("demo.sht")).expect("read demo.sht");
    let wrong_blur_payload = serde_json::json!({
        "layer_id": layer_id,
        "id": "fx_blur",
        "type": "blur",
        "amount": 6,
    })
    .to_string();
    let wrong_blur = run_shitateya(
        &workdir.root,
        &[
            "cli",
            "apply",
            "demo.sht",
            "add_layer_effect",
            &wrong_blur_payload,
        ],
    );
    assert_ne!(
        wrong_blur.status.code(),
        Some(0),
        "blur with undocumented 'amount' must fail"
    );
    let wrong_blur_stderr = String::from_utf8_lossy(&wrong_blur.stderr);
    assert!(
        wrong_blur_stderr.contains("radius") && wrong_blur_stderr.contains("blur_radius"),
        "blur error must guide user to 'radius' or 'blur_radius', got: {wrong_blur_stderr}"
    );
    assert_eq!(
        fs::read(workdir.path("demo.sht")).expect("read demo.sht after failure"),
        before_sht_bytes,
        "failed add_layer_effect must leave demo.sht unchanged"
    );

    // 5b. やり直し: 説明にある名前 `blur_radius` で 6 と指定してぼかしを付ける
    let blur_payload = serde_json::json!({
        "layer_id": layer_id,
        "id": "fx_blur",
        "type": "blur",
        "blur_radius": 6,
    })
    .to_string();
    let blur_ok = run_shitateya(
        &workdir.root,
        &[
            "cli",
            "apply",
            "demo.sht",
            "add_layer_effect",
            &blur_payload,
        ],
    );
    assert_eq!(
        blur_ok.status.code(),
        Some(0),
        "blur with blur_radius=6 failed: {}",
        String::from_utf8_lossy(&blur_ok.stderr)
    );
    let blur_json: Value = serde_json::from_slice(&blur_ok.stdout).expect("blur JSON");
    let layer = blur_json["project"]["layers"]
        .as_array()
        .expect("layers")
        .iter()
        .find(|l| l["id"] == layer_id)
        .expect("target layer");
    let fx = layer["effects"]
        .as_array()
        .expect("effects")
        .iter()
        .find(|e| e["id"] == "fx_blur")
        .expect("fx_blur present");
    assert_eq!(fx["effect"]["type"], "blur");
    assert_eq!(fx["effect"]["radius"], 6.0);

    // 6. 静止画を書き出すと、黒と白の境目の隣（境目から 2px）が中間の明るさ（20〜235）になっている
    let exported = run_shitateya(
        &workdir.root,
        &["cli", "export-image", "demo.sht", "blurred.png"],
    );
    assert_eq!(
        exported.status.code(),
        Some(0),
        "export-image failed: {}",
        String::from_utf8_lossy(&exported.stderr)
    );
    let blurred_png = workdir.path("blurred.png");
    let blurred_left = read_rgb_pixel(&ffmpeg.path, &blurred_png, 98, 50);
    let blurred_right = read_rgb_pixel(&ffmpeg.path, &blurred_png, 102, 50);
    assert!(
        blurred_left.iter().all(|&c| (20..=235).contains(&c)),
        "pixel 2px left of boundary must be mid-gray (20..=235) after blur, got {blurred_left:?}"
    );
    assert!(
        blurred_right.iter().all(|&c| (20..=235).contains(&c)),
        "pixel 2px right of boundary must be mid-gray (20..=235) after blur, got {blurred_right:?}"
    );

    // 迷い・失敗の補完: 影（`drop_shadow`）はこれまでどおり `blur_radius` で指定でき、指定した値が保存される
    let shadow_payload = serde_json::json!({
        "layer_id": layer_id,
        "id": "fx_shadow",
        "type": "drop_shadow",
        "blur_radius": 14,
    })
    .to_string();
    let shadow_ok = run_shitateya(
        &workdir.root,
        &[
            "cli",
            "apply",
            "demo.sht",
            "add_layer_effect",
            &shadow_payload,
        ],
    );
    assert_eq!(
        shadow_ok.status.code(),
        Some(0),
        "drop_shadow with blur_radius failed: {}",
        String::from_utf8_lossy(&shadow_ok.stderr)
    );
    let shadow_json: Value = serde_json::from_slice(&shadow_ok.stdout).expect("shadow JSON");
    let shadow_layer = shadow_json["project"]["layers"]
        .as_array()
        .expect("layers")
        .iter()
        .find(|l| l["id"] == layer_id)
        .expect("target layer");
    let shadow_fx = shadow_layer["effects"]
        .as_array()
        .expect("effects")
        .iter()
        .find(|e| e["id"] == "fx_shadow")
        .expect("fx_shadow present");
    assert_eq!(shadow_fx["effect"]["type"], "drop_shadow");
    assert_eq!(shadow_fx["effect"]["blur_radius"], 14.0);

    // 維持すべき状態: 既存の指定の名前（ぼかしの `radius`）もこれまでどおり受け付ける
    let legacy_blur_payload = serde_json::json!({
        "layer_id": layer_id,
        "id": "fx_blur_legacy",
        "type": "blur",
        "radius": 4,
    })
    .to_string();
    let legacy_ok = run_shitateya(
        &workdir.root,
        &[
            "cli",
            "apply",
            "demo.sht",
            "add_layer_effect",
            &legacy_blur_payload,
        ],
    );
    assert_eq!(
        legacy_ok.status.code(),
        Some(0),
        "blur with legacy 'radius' failed: {}",
        String::from_utf8_lossy(&legacy_ok.stderr)
    );
    let legacy_json: Value = serde_json::from_slice(&legacy_ok.stdout).expect("legacy blur JSON");
    let legacy_layer = legacy_json["project"]["layers"]
        .as_array()
        .expect("layers")
        .iter()
        .find(|l| l["id"] == layer_id)
        .expect("target layer");
    let legacy_fx = legacy_layer["effects"]
        .as_array()
        .expect("effects")
        .iter()
        .find(|e| e["id"] == "fx_blur_legacy")
        .expect("fx_blur_legacy present");
    assert_eq!(legacy_fx["effect"]["type"], "blur");
    assert_eq!(legacy_fx["effect"]["radius"], 4.0);
}

#[test]
fn cli_info_detects_env_override_and_bundled_ffmpeg_without_system_path() {
    let (Ok(host_ffmpeg), Ok(host_ffprobe)) = (
        resolve_media_binary(MediaBinary::Ffmpeg),
        resolve_media_binary(MediaBinary::Ffprobe),
    ) else {
        eprintln!("SKIPPED: host ffmpeg/ffprobe not available");
        return;
    };

    let root = TempDir::new("cli_info_media_binaries");
    let work = root.path("work");
    fs::create_dir_all(&work).expect("work dir created");
    let sample_mp4 = work.join("sample.mp4");
    generate_sample_video(&host_ffmpeg.path, &sample_mp4);

    // 1. 環境変数指定（SHITATEYA_FFMPEG_BIN / SHITATEYA_FFPROBE_BIN）かつ PATH="" の環境:
    //    cli info が両方 true を返し、同じ環境で export-video も完了する
    let isolated_bin = stage_shitateya_binary(&root.path("isolated_env_bin"));
    let env_info = Command::new(&isolated_bin)
        .current_dir(&work)
        .args(["cli", "info"])
        .env_clear()
        .env("PATH", "")
        .env("TMPDIR", &work)
        .env("SHITATEYA_FFMPEG_BIN", &host_ffmpeg.path)
        .env("SHITATEYA_FFPROBE_BIN", &host_ffprobe.path)
        .output()
        .expect("cli info executes with env override");
    assert_eq!(
        env_info.status.code(),
        Some(0),
        "cli info stderr: {}",
        String::from_utf8_lossy(&env_info.stderr)
    );
    let env_json: Value = serde_json::from_slice(&env_info.stdout).expect("cli info JSON");
    assert_eq!(
        env_json["ffmpeg_available"], true,
        "cli info must report ffmpeg_available=true with SHITATEYA_FFMPEG_BIN and PATH='': {env_json}"
    );
    assert_eq!(
        env_json["ffprobe_available"], true,
        "cli info must report ffprobe_available=true with SHITATEYA_FFPROBE_BIN and PATH='': {env_json}"
    );

    // 同じ PATH="" + 環境変数指定の環境で実際に動画書き出しが完了することを確かめる
    let run_isolated = |args: &[&str]| {
        Command::new(&isolated_bin)
            .current_dir(&work)
            .args(args)
            .env_clear()
            .env("PATH", "")
            .env("TMPDIR", &work)
            .env("SHITATEYA_FFMPEG_BIN", &host_ffmpeg.path)
            .env("SHITATEYA_FFPROBE_BIN", &host_ffprobe.path)
            .output()
            .expect("isolated cli command executes")
    };
    let init = run_isolated(&[
        "cli",
        "init",
        "video.sht",
        "--width",
        "160",
        "--height",
        "90",
        "--fps",
        "24",
    ]);
    assert_eq!(init.status.code(), Some(0));
    let clip_payload = serde_json::json!({
        "track_id": "v1",
        "id": "clip_1",
        "name": "Sample",
        "source_path": sample_mp4.to_string_lossy(),
        "start_ms": 0,
        "duration_ms": 1000,
    })
    .to_string();
    let add_clip = run_isolated(&[
        "cli",
        "apply",
        "video.sht",
        "add_timeline_clip",
        &clip_payload,
    ]);
    assert_eq!(
        add_clip.status.code(),
        Some(0),
        "add_timeline_clip failed: {}",
        String::from_utf8_lossy(&add_clip.stderr)
    );
    let exported = run_isolated(&[
        "cli",
        "export-video",
        "video.sht",
        "out.mp4",
        "--quality",
        "draft",
        "--no-subtitles",
    ]);
    assert_eq!(
        exported.status.code(),
        Some(0),
        "export-video with PATH='' and env override failed: {}",
        String::from_utf8_lossy(&exported.stderr)
    );
    assert!(
        fs::metadata(work.join("out.mp4"))
            .expect("exported mp4 exists")
            .len()
            > 0
    );

    // 2. 同梱バイナリ配置（実行ファイル隣に ffmpeg / ffprobe）かつ PATH=""・環境変数未設定の環境:
    //    cli info が両方 true を返す
    let bundle_dir = root.path("Shitateya.app/Contents/MacOS");
    let bundled_bin = stage_shitateya_binary(&bundle_dir);
    link_or_copy_binary(&host_ffmpeg.path, &bundle_dir.join("ffmpeg"));
    link_or_copy_binary(&host_ffprobe.path, &bundle_dir.join("ffprobe"));

    let bundled_info = Command::new(&bundled_bin)
        .current_dir(&work)
        .args(["cli", "info"])
        .env_clear()
        .env("PATH", "")
        .env("TMPDIR", &work)
        .output()
        .expect("cli info executes with bundled binaries");
    assert_eq!(
        bundled_info.status.code(),
        Some(0),
        "bundled cli info stderr: {}",
        String::from_utf8_lossy(&bundled_info.stderr)
    );
    let bundled_json: Value =
        serde_json::from_slice(&bundled_info.stdout).expect("bundled cli info JSON");
    assert_eq!(
        bundled_json["ffmpeg_available"], true,
        "cli info must report ffmpeg_available=true with bundled ffmpeg and PATH='': {bundled_json}"
    );
    assert_eq!(
        bundled_json["ffprobe_available"], true,
        "cli info must report ffprobe_available=true with bundled ffprobe and PATH='': {bundled_json}"
    );

    // 3. いずれの経路にも動画処理機能が存在しない環境では引き続き利用不可と表示される
    let mut missing_cmd = Command::new(&isolated_bin);
    missing_cmd
        .current_dir(&work)
        .args(["cli", "info"])
        .env_clear()
        .env("PATH", "")
        .env("TMPDIR", &work);
    if Path::new("/usr/lib/shitateya/bin/ffmpeg").is_file()
        || Path::new("/usr/local/lib/shitateya/bin/ffmpeg").is_file()
    {
        missing_cmd
            .env("SHITATEYA_FFMPEG_BIN", "/nonexistent/shitateya-ffmpeg")
            .env("SHITATEYA_FFPROBE_BIN", "/nonexistent/shitateya-ffprobe");
    }
    let missing_info = missing_cmd
        .output()
        .expect("cli info executes without ffmpeg");
    assert_eq!(missing_info.status.code(), Some(0));
    let missing_json: Value =
        serde_json::from_slice(&missing_info.stdout).expect("missing cli info JSON");
    assert_eq!(
        missing_json["ffmpeg_available"], false,
        "cli info must report ffmpeg_available=false when unavailable: {missing_json}"
    );
    assert_eq!(
        missing_json["ffprobe_available"], false,
        "cli info must report ffprobe_available=false when unavailable: {missing_json}"
    );
}
