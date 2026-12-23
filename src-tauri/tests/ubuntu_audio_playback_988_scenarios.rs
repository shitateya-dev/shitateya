//! Scenario tests for Issue #988:
//! - Loopback HTTP/1.1 Range streaming server (auth, Host, CORS, traversal, symlink, 416, JPEG/PNG, SHAU audio)
//! - Native Rust audio engine primitives (ring buffer underrun, real PCM metering, headless non-panic)

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetLibraryKind, SaveAssetToLibraryRequest,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_lib::media_http_server::{
    constant_time_eq, decode_safe_segment, parse_single_byte_range, MediaHttpServer,
};
use shitateya_lib::native_audio::{
    compute_pcm_meter, AudioRingBuffer, NativeAudioEngine, StartTimelineAudioRequest,
};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "shitateya_988_{label}_{}_{}",
        std::process::id(),
        TEMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn write_test_wav(path: &PathBuf, duration_sec: u32, freq_hz: f32) {
    let sample_rate = 48_000u32;
    let channels = 2u16;
    let bits_per_sample = 16u16;
    let num_frames = sample_rate * duration_sec;
    let data_bytes = num_frames * u32::from(channels) * u32::from(bits_per_sample / 8);

    let mut wav = Vec::with_capacity((44 + data_bytes) as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample / 8);
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    let block_align = channels * (bits_per_sample / 8);
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&bits_per_sample.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..num_frames {
        let t = i as f32 / sample_rate as f32;
        let sample = (t * freq_hz * std::f32::consts::TAU).sin() * 0.4;
        let q = (sample * i16::MAX as f32) as i16;
        wav.extend_from_slice(&q.to_le_bytes());
        wav.extend_from_slice(&q.to_le_bytes());
    }
    fs::write(path, wav).expect("write wav");
}

fn raw_http_request(port: u16, raw: &str) -> (String, Vec<u8>) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect loopback");
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .expect("set timeout");
    stream.write_all(raw.as_bytes()).expect("send request");
    stream.flush().expect("flush");
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).expect("read response");
    let split = resp
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("HTTP header separator");
    let head = String::from_utf8_lossy(&resp[..split]).to_string();
    let body = resp[split + 4..].to_vec();
    (head, body)
}

#[test]
fn loopback_http_server_enforces_security_range_cors_and_serves_library_and_jpeg_frames() {
    let dir = temp_dir("http_scenario");
    let lib_dir = dir.join("library");
    let cache_dir = dir.join("cache");
    let wav_path = dir.join("TK_voice.wav");
    write_test_wav(&wav_path, 1, 440.0);

    let app = Arc::new(
        ShitateyaApp::with_in_memory_presets()
            .with_asset_library_dir(&lib_dir)
            .with_preview_cache_dir(&cache_dir),
    );
    let project = app
        .create_project(
            "AudioPlayback988".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let saved_entry = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: wav_path.to_string_lossy().to_string(),
            title: "TK_voice".to_string(),
            kind: Some(AssetLibraryKind::Audio),
            recipe: AssetCreationRecipe::default(),
            source_project: Some("AudioPlayback988".to_string()),
        })
        .expect("save wav to library");

    // Seed a valid minimal preview cache MP4 file (ftyp + moov + mdat) for Range tests
    let proj_cache = cache_dir.join(&project.document.id);
    fs::create_dir_all(&proj_cache).expect("create cache project dir");
    let mut fake_mp4 = vec![0u8; 64];
    fake_mp4[0..4].copy_from_slice(&20u32.to_be_bytes());
    fake_mp4[4..8].copy_from_slice(b"ftyp");
    fake_mp4[8..12].copy_from_slice(b"isom");
    fake_mp4[20..24].copy_from_slice(&20u32.to_be_bytes());
    fake_mp4[24..28].copy_from_slice(b"moov");
    fake_mp4[40..44].copy_from_slice(&24u32.to_be_bytes());
    fake_mp4[44..48].copy_from_slice(b"mdat");
    fs::write(proj_cache.join("abcd1234.mp4"), &fake_mp4).expect("write cache mp4");

    #[cfg(unix)]
    {
        let secret = dir.join("secret.mp4");
        fs::write(&secret, &fake_mp4).expect("write secret outside cache");
        let _ = std::os::unix::fs::symlink(&secret, proj_cache.join("evil_link.mp4"));
    }

    let server = MediaHttpServer::start(Arc::clone(&app)).expect("start media server");
    let port = server.port();
    let base_prefix = server
        .base_url()
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .expect("base url format")
        .to_string();

    // 1. Valid library-media GET with Range -> 206 Partial Content + CORS headers + nosniff
    let (head, body) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/library-media/{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: tauri://localhost\r\nRange: bytes=0-43\r\n\r\n",
            saved_entry.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 206 Partial Content"), "{head}");
    assert!(head.contains("Content-Type: audio/wav"), "{head}");
    assert!(head.contains("Accept-Ranges: bytes"), "{head}");
    assert!(head.contains("Content-Range: bytes 0-43/"), "{head}");
    assert!(
        head.contains("Access-Control-Allow-Origin: tauri://localhost"),
        "{head}"
    );
    assert!(
        head.contains(
            "Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length"
        ),
        "{head}"
    );
    assert!(head.contains("X-Content-Type-Options: nosniff"), "{head}");
    assert_eq!(body.len(), 44);
    assert_eq!(&body[0..4], b"RIFF");

    // 2. Omitted Origin (same-origin / non-CORS WebView) succeeds without ACAO
    let (head, _) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/library-media/{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            saved_entry.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 200 OK"), "{head}");
    assert!(!head.contains("Access-Control-Allow-Origin:"), "{head}");

    // 3. OPTIONS preflight returns 204 + Expose-Headers
    let (head, _) = raw_http_request(
        port,
        &format!(
            "OPTIONS {base_prefix}/preview-cache/{}/abcd1234.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://localhost:1420\r\n\r\n",
            project.document.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 204 No Content"), "{head}");
    assert!(
        head.contains("Access-Control-Allow-Origin: http://localhost:1420"),
        "{head}"
    );
    assert!(
        head.contains("Access-Control-Allow-Headers: Range"),
        "{head}"
    );

    // 4. preview-cache MP4 Range 206
    let (head, body) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/preview-cache/{}/abcd1234.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nRange: bytes=0-19\r\n\r\n",
            project.document.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 206 Partial Content"), "{head}");
    assert!(head.contains("Content-Type: video/mp4"), "{head}");
    assert_eq!(body.len(), 20);
    assert_eq!(&body[4..8], b"ftyp");

    // 4. HEAD returns empty body with headers; oversized header returns 400
    let (head_only, head_body) = raw_http_request(
        port,
        &format!(
            "HEAD {base_prefix}/preview-cache/{}/abcd1234.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            project.document.id
        ),
    );
    assert!(head_only.starts_with("HTTP/1.1 200 OK"), "{head_only}");
    assert!(head_only.contains("Content-Length: 64"), "{head_only}");
    assert!(head_only.contains("Vary: Origin"), "{head_only}");
    assert!(head_body.is_empty());

    let huge_hdr = "X-Pad: ".to_string() + &"a".repeat(20_000);
    let (bad_head, _) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/preview-cache/{}/abcd1234.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{huge_hdr}\r\n\r\n",
            project.document.id
        ),
    );
    assert!(
        bad_head.starts_with("HTTP/1.1 400 Bad Request"),
        "{bad_head}"
    );

    // 5. Invalid / multi / reversed Range -> 416
    for bad_range in [
        "bytes=999999999-",
        "bytes=20-10",
        "bytes=-0",
        "bytes=0-1, 2-3",
    ] {
        let (head, _) = raw_http_request(
            port,
            &format!(
                "GET {base_prefix}/preview-cache/{}/abcd1234.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nRange: {bad_range}\r\n\r\n",
                project.document.id
            ),
        );
        assert!(
            head.starts_with("HTTP/1.1 416 Range Not Satisfiable"),
            "range={bad_range} head={head}"
        );
        assert!(head.contains("Content-Range: bytes */64"), "{head}");
    }

    // 6. Security rejections: bad token, bad Host, Origin: null, POST method, traversal
    let (head, _) = raw_http_request(
        port,
        &format!(
            "GET /deadbeef/library-media/{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            saved_entry.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 403 Forbidden"), "{head}");

    let (head, _) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/library-media/{} HTTP/1.1\r\nHost: evil.example.com:{port}\r\n\r\n",
            saved_entry.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 403 Forbidden"), "{head}");

    let (head, _) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/library-media/{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: null\r\n\r\n",
            saved_entry.id
        ),
    );
    assert!(head.starts_with("HTTP/1.1 403 Forbidden"), "{head}");

    let (head, _) = raw_http_request(
        port,
        &format!(
            "POST {base_prefix}/library-media/{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            saved_entry.id
        ),
    );
    assert!(
        head.starts_with("HTTP/1.1 405 Method Not Allowed"),
        "{head}"
    );

    let (head, _) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/library-media/%2e%2e%2fsecret HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ),
    );
    assert!(head.starts_with("HTTP/1.1 400 Bad Request"), "{head}");

    #[cfg(unix)]
    {
        let (head, _) = raw_http_request(
            port,
            &format!(
                "GET {base_prefix}/preview-cache/{}/evil_link.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
                project.document.id
            ),
        );
        assert!(
            head.starts_with("HTTP/1.1 404 Not Found"),
            "symlink must be blocked: {head}"
        );
    }

    // 7. timeline-frame JPEG vs PNG
    let (jpg_head, jpg_body) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/timeline-frame/{}?timeMs=0&maxWidth=320&format=jpeg&quality=82 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            project.document.id
        ),
    );
    assert!(jpg_head.starts_with("HTTP/1.1 200 OK"), "{jpg_head}");
    assert!(jpg_head.contains("Content-Type: image/jpeg"), "{jpg_head}");
    assert!(
        jpg_body.starts_with(&[0xFF, 0xD8]),
        "expected JPEG SOI header"
    );

    let (png_head, png_body) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/timeline-frame/{}?timeMs=0&maxWidth=320&format=png HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            project.document.id
        ),
    );
    assert!(png_head.starts_with("HTTP/1.1 200 OK"), "{png_head}");
    assert!(png_head.contains("Content-Type: image/png"), "{png_head}");
    assert!(
        png_body.starts_with(&[0x89, 0x50, 0x4E, 0x47]),
        "expected PNG signature"
    );

    // 8. timeline-audio returns valid SHAU binary packet
    let (aud_head, aud_body) = raw_http_request(
        port,
        &format!(
            "GET {base_prefix}/timeline-audio/{}?startFrame=0&frames=256 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",
            project.document.id
        ),
    );
    assert!(aud_head.starts_with("HTTP/1.1 200 OK"), "{aud_head}");
    assert!(aud_body.starts_with(b"SHAU"), "expected SHAU header");

    // Helper sanity checks
    assert!(constant_time_eq(b"abcdef", b"abcdef"));
    assert!(!constant_time_eq(b"abcdef", b"abcdeg"));
    assert!(decode_safe_segment("%2e%2e").is_none());
    assert!(decode_safe_segment("a%2fb").is_none());
    assert_eq!(parse_single_byte_range("bytes=10-19", 100), Some((10, 19)));
    assert_eq!(parse_single_byte_range("bytes=10-19, 20-29", 100), None);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn native_audio_ring_buffer_metering_and_headless_mode_are_safe_and_honest() {
    // 1. Ring buffer zero-fill & underrun accounting
    let mut ring = AudioRingBuffer::new(256);
    assert_eq!(ring.available_frames(), 0);
    let pushed = ring.push_stereo(&[0.5, -0.5, 0.25, -0.25]);
    assert_eq!(pushed, 2);
    let mut out = vec![9.0f32; 8];
    let (got, under) = ring.pop_stereo_zero_fill(&mut out, 4);
    assert_eq!(got, 2);
    assert!(under);
    assert_eq!(ring.underrun_count(), 1);
    assert_eq!(&out[0..4], &[0.5, -0.5, 0.25, -0.25]);
    assert_eq!(&out[4..8], &[0.0, 0.0, 0.0, 0.0]);

    // 2. Real PCM meter: silence MUST be inactive, real signal MUST reflect peak/RMS/clipping
    let silence_meter = compute_pcm_meter(&[0.0; 16]);
    assert!(!silence_meter.active);
    assert_eq!(silence_meter.peak_left, 0.0);
    assert_eq!(silence_meter.peak_right, 0.0);

    let tone_meter = compute_pcm_meter(&[0.5, -0.25, 0.5, -0.25]);
    assert!(tone_meter.active);
    assert!((tone_meter.peak_left - 0.5).abs() < 1e-4);
    assert!((tone_meter.peak_right - 0.25).abs() < 1e-4);
    assert!(!tone_meter.clipping);

    let clip_meter = compute_pcm_meter(&[1.25, 0.1]);
    assert!(clip_meter.clipping);

    // 3. Headless environment (no audio device): NEVER panics, reports device_available: false,
    //    sets explicit error, and keeps meter strictly inactive.
    std::env::set_var("SHITATEYA_DISABLE_NATIVE_AUDIO", "1");
    let app = Arc::new(ShitateyaApp::with_in_memory_presets());
    let engine = NativeAudioEngine::new(app);
    let status = engine.status();
    assert!(!status.device_available);
    assert!(status.device_error.is_some());
    assert!(!status.meter.active);

    let started = engine.start_timeline(StartTimelineAudioRequest {
        project_id: "proj_headless".to_string(),
        revision: 1,
        mix_preset: None,
        start_ms: 0,
        duration_ms: 5_000,
        rate: 1.0,
        volume: 1.0,
        muted: false,
        loop_playback: false,
    });
    assert!(!started.is_playing);
    assert!(!started.device_available);
    assert!(started.error.is_some());
    assert!(!started.meter.active);

    // Revision change must bump generation so stale clocks are discarded; muted stays inactive.
    let updated = engine.update_timeline_params(2, None, 1.0, 0.5, true, false);
    assert!(updated.generation > started.generation);
    assert!(updated.muted);
    assert!(!updated.meter.active);

    let lib_started = engine.start_library_preview("missing_id".to_string(), 0);
    assert!(!lib_started.is_playing);
    assert!(lib_started.error.is_some());
    assert!(!lib_started.meter.active);
    std::env::remove_var("SHITATEYA_DISABLE_NATIVE_AUDIO");
}
