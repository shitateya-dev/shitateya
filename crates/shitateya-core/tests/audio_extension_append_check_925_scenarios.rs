use shitateya_core::app::{AppendMediaClipRequest, AppendMediaClipsOptions, ShitateyaApp};
use shitateya_core::features::project::domain::CanvasSpec;

fn test_canvas() -> CanvasSpec {
    CanvasSpec {
        width: 320,
        height: 180,
        fps: 24,
        background_hex: "#141518".to_string(),
    }
}

#[test]
fn append_media_clips_routes_only_valid_audio_extensions_to_audio_track() {
    let cases: &[(&str, &str, &str)] = &[
        // 1. 通常の対応音声ファイル（7形式）
        ("/assets/bgm.wav", "a_bgm", "normal_wav"),
        ("/assets/sfx.MP3", "a_bgm", "upper_mp3"),
        ("C:\\audio\\voice.flac", "a_bgm", "win_sep_flac"),
        ("/assets/a.b.m4a", "a_bgm", "multi_dot_m4a"),
        ("/assets/loop.aac", "a_bgm", "normal_aac"),
        ("/assets/amb.ogg", "a_bgm", "normal_ogg"),
        ("/assets/chat.opus", "a_bgm", "normal_opus"),
        // 2. 前後空白を含む対応音声ファイル
        ("/assets/bgm.wav ", "a_bgm", "trailing_space_wav"),
        ("  sfx.MP3\t", "a_bgm", "leading_and_tab_mp3"),
        // 3. 拡張子なし・音声形式名と同名のファイル名
        ("mp3", "v1", "bare_mp3"),
        ("wav", "v1", "bare_wav"),
        ("flac", "v1", "bare_flac"),
        ("m4a", "v1", "bare_m4a"),
        ("aac", "v1", "bare_aac"),
        ("ogg", "v1", "bare_ogg"),
        ("opus", "v1", "bare_opus"),
        ("/dir/wav", "v1", "dir_no_ext_wav"),
        ("C:\\dir\\mp3", "v1", "win_dir_no_ext_mp3"),
        // 4. 本体を持たない隠しファイル名
        (".wav", "v1", "dotfile_wav"),
        (".mp3", "v1", "dotfile_mp3"),
        ("/dir/.ogg", "v1", "dir_dotfile_ogg"),
        ("C:\\dir\\.flac", "v1", "win_dir_dotfile_flac"),
        // 5. 別拡張子・フォルダ名のみドット付き
        ("bgm.wav.mp4", "v1", "double_ext_mp4"),
        ("dir.mp3/clip.bin", "v1", "dot_in_dir_only"),
    ];

    let mut failures = Vec::new();
    for &(source_path, expected_track, label) in cases {
        let app = ShitateyaApp::with_in_memory_presets();
        let snap = app
            .create_project("音声判定テスト".to_string(), test_canvas(), "test")
            .unwrap();
        let tl = app
            .append_media_clips(
                &snap.document.id,
                &[AppendMediaClipRequest {
                    asset_id: None,
                    source_path: Some(source_path.to_string()),
                    name: None,
                    duration_ms: Some(1000),
                }],
                AppendMediaClipsOptions::default(),
                "test",
            )
            .expect("append_media_clips must succeed");

        let actual_track = tl
            .tracks
            .iter()
            .find(|t| !t.clips.is_empty())
            .map(|t| t.id.as_str())
            .unwrap_or("<none>");
        println!(
            "CASE {label}: path={source_path:?} actual={actual_track} expected={expected_track}"
        );
        if actual_track != expected_track {
            failures.push(format!(
                "{label} ({source_path:?}): actual={actual_track}, expected={expected_track}"
            ));
        }
    }

    assert!(
        failures.is_empty(),
        "append_media_clips track routing mismatches:\n{}",
        failures.join("\n")
    );
}
