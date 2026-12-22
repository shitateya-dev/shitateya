//! 利用者シナリオ正本: docs/system/scenarios/cache-integrity-504.md（Issue #504）
//!
//! 1. 長尺（60 秒・30 区間・160×90・10fps）で冒頭・中間（複合クリップ内＋2 秒境界跨ぎ）・終盤に
//!    共有素材を配置 → 同名・同バイト長・同一 mtime 上書き → 対象 4 区間のみ選択的無効化、
//!    無関係 26 区間はキャッシュヒット＆実画素不変、ランダム往復スクラブで古い絵 0 コマ、
//!    さらに非 0 バイト破損キャッシュ MP4 からの安全な再生成を検証する。
//! 2. 5 経路（初回再生・繰り返し再生・同一キャッシュ共有＆閉鎖中上書き含む `.sht` 開き直し・
//!    最終 MP4 書き出し・キャッシュ残存／剪定後の Undo）すべての版一致と、
//!    冒頭・中間・終盤 3 合図点での映像フラッシュ×1kHz 音声ビープ（実 PCM）一致（±1 フレーム以内）を検証する。
//! 3. 短尺（10 秒）・長尺（60 秒）両方で修正前後の 4 指標（表示待ち時間・飛んだコマ数・
//!    OS 実 RSS メモリ・納品書き出し時間）を実測比較し、事前定義の許容範囲判定を検証する。

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use image::{ImageBuffer, Rgba};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, CacheBudgetThresholds, CacheMetricsSample, ClipColorAdjustment,
    ClipPlacementMode, ClipTransform, CompoundClipSelectionRef, CreateCompoundClipSpec,
    NestedClipPatch, PlaceCompoundReferenceSpec, PreviewCachePlanner, PreviewCacheSegmentState,
    TimelineClip, TrackKind, VideoExportSpec, AUDIO_SAMPLE_RATE,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

const TEST_WIDTH: u32 = 160;
const TEST_HEIGHT: u32 = 90;
const TEST_FPS: u32 = 10;

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!(
        "shitateya_cache_integrity_504_{label}_{}_{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

struct TempDirGuard(PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Writes an uncompressed 24-bit BMP of exact fixed byte length (`54 + w*h*3` when `w*3 % 4 == 0`).
/// Changing the RGB color keeps the exact same file size byte-for-byte.
fn write_solid_bmp(path: &Path, width: u32, height: u32, rgb: [u8; 3]) {
    let row_bytes = (width * 3) as usize;
    assert_eq!(row_bytes % 4, 0, "width*3 must be 4-byte aligned");
    let pixel_bytes = row_bytes * (height as usize);
    let file_size = 54 + pixel_bytes;

    let mut data = Vec::with_capacity(file_size);
    // BITMAPFILEHEADER (14 bytes)
    data.extend_from_slice(b"BM");
    data.extend_from_slice(&(file_size as u32).to_le_bytes());
    data.extend_from_slice(&0_u16.to_le_bytes());
    data.extend_from_slice(&0_u16.to_le_bytes());
    data.extend_from_slice(&54_u32.to_le_bytes());
    // BITMAPINFOHEADER (40 bytes)
    data.extend_from_slice(&40_u32.to_le_bytes());
    data.extend_from_slice(&(width as i32).to_le_bytes());
    data.extend_from_slice(&(height as i32).to_le_bytes());
    data.extend_from_slice(&1_u16.to_le_bytes()); // planes
    data.extend_from_slice(&24_u16.to_le_bytes()); // bpp
    data.extend_from_slice(&0_u32.to_le_bytes()); // BI_RGB
    data.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
    data.extend_from_slice(&2835_i32.to_le_bytes());
    data.extend_from_slice(&2835_i32.to_le_bytes());
    data.extend_from_slice(&0_u32.to_le_bytes());
    data.extend_from_slice(&0_u32.to_le_bytes());

    let bgr = [rgb[2], rgb[1], rgb[0]];
    for _ in 0..(width * height) {
        data.extend_from_slice(&bgr);
    }
    fs::write(path, data).expect("write solid bmp");
}

/// Overwrites `path` with a new solid BMP while preserving the EXACT original `mtime`
/// and verifying the exact same byte length.
fn overwrite_solid_bmp_preserving_size_and_mtime(path: &Path, rgb: [u8; 3]) {
    let meta_before = fs::metadata(path).expect("metadata before overwrite");
    let orig_len = meta_before.len();
    let orig_mtime = meta_before.modified().expect("orig mtime");

    write_solid_bmp(path, TEST_WIDTH, TEST_HEIGHT, rgb);
    let file = OpenOptions::new()
        .write(true)
        .open(path)
        .expect("open bmp for set_modified");
    file.set_modified(orig_mtime)
        .expect("restore exact original mtime");

    let meta_after = fs::metadata(path).expect("metadata after overwrite");
    assert_eq!(
        meta_after.len(),
        orig_len,
        "byte length must stay identical for strict same-size overwrite test"
    );
    assert_eq!(
        meta_after.modified().expect("after mtime"),
        orig_mtime,
        "mtime must stay identical for strict same-mtime overwrite test"
    );
}

/// Writes a deterministic 48kHz stereo 16-bit PCM WAV file of fixed duration.
fn write_pcm_wav(path: &Path, duration_ms: u32, freq_hz: f64, amplitude: f64) {
    let sample_rate = AUDIO_SAMPLE_RATE;
    let num_frames = ((u64::from(sample_rate) * u64::from(duration_ms)) / 1_000) as usize;
    let channels = 2_u16;
    let bits_per_sample = 16_u16;
    let data_bytes = (num_frames * usize::from(channels) * 2) as u32;
    let riff_size = 36 + data_bytes;

    let mut out = Vec::with_capacity((44 + data_bytes) as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample / 8);
    out.extend_from_slice(&byte_rate.to_le_bytes());
    let block_align = channels * (bits_per_sample / 8);
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..num_frames {
        let t = (i as f64) / f64::from(sample_rate);
        let s = if amplitude <= 0.0 || freq_hz <= 0.0 {
            0.0
        } else {
            amplitude * (2.0 * std::f64::consts::PI * freq_hz * t).sin()
        };
        let q = (s.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
        out.extend_from_slice(&q.to_le_bytes());
    }
    fs::write(path, out).expect("write wav");
}

fn overwrite_wav_preserving_size_and_mtime(
    path: &Path,
    duration_ms: u32,
    freq_hz: f64,
    amplitude: f64,
) {
    let meta_before = fs::metadata(path).expect("wav meta before");
    let orig_len = meta_before.len();
    let orig_mtime = meta_before.modified().expect("wav mtime");

    write_pcm_wav(path, duration_ms, freq_hz, amplitude);
    let file = OpenOptions::new()
        .write(true)
        .open(path)
        .expect("open wav for set_modified");
    file.set_modified(orig_mtime).expect("restore wav mtime");

    let meta_after = fs::metadata(path).expect("wav meta after");
    assert_eq!(meta_after.len(), orig_len);
    assert_eq!(meta_after.modified().expect("after wav mtime"), orig_mtime);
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

fn decode_png_rgba(bytes: &[u8]) -> ImageBuffer<Rgba<u8>, Vec<u8>> {
    image::load_from_memory(bytes)
        .expect("decode PNG bytes")
        .to_rgba8()
}

fn extract_mp4_frame_rgba(mp4_path: &Path, time_ms: u32) -> ImageBuffer<Rgba<u8>, Vec<u8>> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let seek_sec = format!("{:.3}", f64::from(time_ms) / 1_000.0);
    let out = Command::new(&ffmpeg.path)
        .args(["-hide_banner", "-loglevel", "error", "-ss", &seek_sec, "-i"])
        .arg(mp4_path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"])
        .output()
        .expect("run ffmpeg frame extract");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "failed to extract frame at {}ms from {}: {}",
        time_ms,
        mp4_path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn extract_mp4_audio_mono_f32(mp4_path: &Path) -> Vec<f32> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out = Command::new(&ffmpeg.path)
        .args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(mp4_path)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            &AUDIO_SAMPLE_RATE.to_string(),
            "-f",
            "f32le",
            "-",
        ])
        .output()
        .expect("run ffmpeg audio extract");
    assert!(
        out.status.success() && out.stdout.len() >= 4,
        "failed to extract PCM from {}: {}",
        mp4_path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| f32::from_le_bytes(*chunk))
        .collect()
}

fn mean_center_rgb(img: &ImageBuffer<Rgba<u8>, Vec<u8>>) -> (f64, f64, f64) {
    let (w, h) = img.dimensions();
    let x0 = w / 4;
    let x1 = (w * 3) / 4;
    let y0 = h / 4;
    let y1 = (h * 3) / 4;
    let mut r = 0.0_f64;
    let mut g = 0.0_f64;
    let mut b = 0.0_f64;
    let mut count = 0_u64;
    for y in y0..y1 {
        for x in x0..x1 {
            let px = img.get_pixel(x, y);
            r += f64::from(px[0]);
            g += f64::from(px[1]);
            b += f64::from(px[2]);
            count += 1;
        }
    }
    let denom = count.max(1) as f64;
    (r / denom, g / denom, b / denom)
}

fn is_red_dominant(rgb: (f64, f64, f64)) -> bool {
    rgb.0 > 170.0 && rgb.0 > rgb.2 + 100.0 && rgb.0 > rgb.1 + 100.0
}

fn is_blue_dominant(rgb: (f64, f64, f64)) -> bool {
    rgb.2 > 170.0 && rgb.2 > rgb.0 + 100.0 && rgb.2 > rgb.1 + 80.0
}

fn is_green_dominant(rgb: (f64, f64, f64)) -> bool {
    rgb.1 > 170.0 && rgb.1 > rgb.0 + 100.0 && rgb.1 > rgb.2 + 100.0
}

fn is_neutral_gray(rgb: (f64, f64, f64)) -> bool {
    let max_c = rgb.0.max(rgb.1).max(rgb.2);
    let min_c = rgb.0.min(rgb.1).min(rgb.2);
    (max_c - min_c) < 25.0 && rgb.0 < 100.0
}

fn is_white_flash(rgb: (f64, f64, f64)) -> bool {
    rgb.0 > 205.0 && rgb.1 > 205.0 && rgb.2 > 205.0
}

fn compute_psnr_db(a: &ImageBuffer<Rgba<u8>, Vec<u8>>, b: &ImageBuffer<Rgba<u8>, Vec<u8>>) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let total_channels = f64::from(a.width() * a.height() * 3);
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse += diff * diff;
        }
    }
    mse /= total_channels.max(1.0);
    if mse <= 1e-9 {
        99.0
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

/// Finds the first 10ms window inside `[cue_ms - 300, cue_ms + 300]` whose RMS exceeds `0.10`.
fn detect_beep_onset_ms(mono_pcm: &[f32], cue_ms: u32) -> Option<u32> {
    let window_samples = (AUDIO_SAMPLE_RATE as usize) / 100; // 10ms = 480 samples
    let search_start_ms = cue_ms.saturating_sub(300);
    let search_end_ms = cue_ms.saturating_add(300);
    let mut t_ms = search_start_ms;
    while t_ms <= search_end_ms {
        let start_idx = ((u64::from(t_ms) * u64::from(AUDIO_SAMPLE_RATE)) / 1_000) as usize;
        let end_idx = (start_idx + window_samples).min(mono_pcm.len());
        if end_idx > start_idx {
            let energy: f64 = mono_pcm[start_idx..end_idx]
                .iter()
                .map(|&s| f64::from(s) * f64::from(s))
                .sum();
            let rms = (energy / ((end_idx - start_idx) as f64)).sqrt();
            if rms > 0.10 {
                return Some(t_ms);
            }
        }
        t_ms = t_ms.saturating_add(10);
    }
    None
}

fn render_full_preview_mono_pcm(
    app: &ShitateyaApp,
    project_id: &str,
    duration_ms: u32,
) -> Vec<f32> {
    let total_frames = ((u64::from(duration_ms) * u64::from(AUDIO_SAMPLE_RATE)) / 1_000) as usize;
    let mut mono = Vec::with_capacity(total_frames);
    let chunk_size = 24_000_usize; // 0.5s per chunk
    let mut cursor = 0_usize;
    while cursor < total_frames {
        let count = chunk_size.min(total_frames - cursor);
        let chunk = app
            .render_timeline_audio_chunk(
                project_id,
                cursor as u64,
                count,
                Some(AudioMixPreset::FullMix),
            )
            .expect("render preview audio chunk");
        for pair in chunk.samples.as_chunks::<2>().0 {
            mono.push(0.5 * (pair[0] + pair[1]));
        }
        cursor += count;
    }
    mono
}

fn extract_frame_from_cache_plan(
    app: &ShitateyaApp,
    project_id: &str,
    plan: &shitateya_core::features::timeline::domain::PreviewCachePlan,
    timeline_ms: u32,
) -> (u32, String, ImageBuffer<Rgba<u8>, Vec<u8>>) {
    let seg = plan
        .segments
        .iter()
        .find(|s| timeline_ms >= s.start_ms && timeline_ms < s.end_ms)
        .unwrap_or_else(|| plan.segments.last().expect("non-empty cache plan"));
    assert_eq!(
        seg.state,
        PreviewCacheSegmentState::Ready,
        "segment #{} covering {}ms must be Ready",
        seg.index,
        timeline_ms
    );
    let mp4 = app
        .resolve_preview_cache_segment_path(project_id, &seg.hash)
        .expect("resolved segment mp4");
    let local_ms = timeline_ms.saturating_sub(seg.start_ms);
    let img = extract_mp4_frame_rgba(&mp4, local_ms);
    (seg.index, seg.hash.clone(), img)
}

#[test]
fn scenario_1_long_form_60s_selective_invalidation_same_size_mtime_overwrite_and_zero_stale_frames()
{
    if !is_media_binary_available(MediaBinary::Ffmpeg) {
        eprintln!("skipping scenario 1: ffmpeg unavailable");
        return;
    }

    let tmp = TempDirGuard(unique_temp_dir("s1_long_60s"));
    let fixtures = tmp.0.join("fixtures");
    let cache_dir = tmp.0.join("cache");
    fs::create_dir_all(&fixtures).expect("fixtures dir");

    let bg_gray = fixtures.join("bg_gray.bmp");
    let shared_art = fixtures.join("shared_art.bmp");
    write_solid_bmp(&bg_gray, TEST_WIDTH, TEST_HEIGHT, [48, 52, 60]);
    write_solid_bmp(&shared_art, TEST_WIDTH, TEST_HEIGHT, [225, 32, 32]); // Version A: Red

    let app = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let created = app
        .create_project(
            "Issue504_Long60s_CacheIntegrity".to_string(),
            CanvasSpec {
                width: TEST_WIDTH,
                height: TEST_HEIGHT,
                fps: TEST_FPS,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create 60s project");
    let pid = created.document.id;

    // Track v1: 30 independent 2s gray background clips covering 0..60,000 ms.
    for seg_idx in 0..30_u32 {
        let clip = make_clip(
            &format!("bg_{seg_idx:02}"),
            &format!("背景 {seg_idx}"),
            &bg_gray,
            seg_idx * 2_000,
            2_000,
        );
        app.add_timeline_clip(&pid, "v1", clip, ClipPlacementMode::Exact, "test")
            .expect("add bg clip");
    }

    // Track v2: Shared art at Opening (0..2s -> seg #0), Middle compound clip crossing 2s boundary
    // (29,500..30,500 ms -> seg #14 & seg #15), and Ending (58..60s -> seg #29).
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("shared_open", "冒頭共有絵", &shared_art, 0, 2_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add opening shared clip");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("shared_mid_raw", "中間共有絵", &shared_art, 29_500, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add middle shared clip");
    app.create_compound_clip(
        &pid,
        CreateCompoundClipSpec {
            compound_id: Some("cmp_mid_shared".to_string()),
            name: Some("中間共有場面".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: "v2".to_string(),
                clip_id: "shared_mid_raw".to_string(),
            }],
        },
        "test",
    )
    .expect("wrap middle shared clip into compound clip");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("shared_end", "終盤共有絵", &shared_art, 58_000, 2_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add ending shared clip");

    // 1. Build full 60s preview cache (30 segments).
    let plan_v1 = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("build initial 60s cache");
    assert_eq!(plan_v1.total_count, 30);
    assert_eq!(plan_v1.ready_count, 30);

    // Verify dependency map detects compound clip & all 4 segments using shared_art.
    let deps = app
        .inspect_preview_cache_dependencies(&pid)
        .expect("inspect dependencies");
    assert_eq!(deps.len(), 30);
    assert!(deps[14].includes_compound_clip);
    assert!(deps[15].includes_compound_clip);

    // Verify Version A pixels (Red at shared, Gray at unrelated) and prime STILL_IMAGE_CACHE.
    let unrelated_10s_before = extract_frame_from_cache_plan(&app, &pid, &plan_v1, 10_500).2;
    let unrelated_44s_before = extract_frame_from_cache_plan(&app, &pid, &plan_v1, 44_500).2;
    assert!(is_neutral_gray(mean_center_rgb(&unrelated_10s_before)));
    assert!(is_neutral_gray(mean_center_rgb(&unrelated_44s_before)));
    for &t_ms in &[500_u32, 29_700, 30_300, 59_000] {
        let rendered = app
            .render_timeline_frame(&pid, t_ms, None)
            .expect("render v1 still frame");
        assert!(
            is_red_dominant(mean_center_rgb(&decode_png_rgba(&rendered.bytes))),
            "expected Red at {t_ms}ms before overwrite"
        );
    }

    // 2. Non-zero corrupted MP4 cache resilience checks on segment #5:
    //    (a) non-zero garbage bytes, and (b) mid-file truncated real MP4 (valid ftyp header, missing moov/mdat).
    let seg5_path = app
        .resolve_preview_cache_segment_path(&pid, &plan_v1.segments[5].hash)
        .expect("seg 5 path");
    let valid_seg5_bytes = fs::read(&seg5_path).expect("read valid seg5 mp4");
    assert!(valid_seg5_bytes.len() > 256);

    // (a) Non-zero garbage bytes
    fs::write(&seg5_path, vec![0xDE_u8; 256]).expect("write non-zero corrupt mp4");
    assert!(
        app.resolve_preview_cache_segment_path(&pid, &plan_v1.segments[5].hash)
            .is_none(),
        "corrupt non-zero mp4 must NOT resolve as valid cache"
    );

    // (b) Truncated mid-file real MP4 (keeps valid leading ftyp box, cuts off moov/mdat)
    let trunc_len = 128.min(valid_seg5_bytes.len() / 2);
    fs::write(&seg5_path, &valid_seg5_bytes[..trunc_len]).expect("write truncated real mp4");
    assert!(
        app.resolve_preview_cache_segment_path(&pid, &plan_v1.segments[5].hash)
            .is_none(),
        "mid-file truncated mp4 with valid ftyp must NOT resolve as valid cache"
    );
    let plan_after_corrupt = app
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect after truncated mp4");
    assert_eq!(
        plan_after_corrupt.segments[5].state,
        PreviewCacheSegmentState::Pending,
        "truncated non-zero mp4 must become Pending"
    );
    let plan_recovered = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(10_000))
        .expect("re-render truncated seg #5");
    assert_eq!(plan_recovered.ready_count, 30);

    // 2c. Dedicated single-layer project to verify STILL_IMAGE_CACHE direct same-slot hit
    //     (no other clip/track can evict shared_art.bmp between the two consecutive renders).
    let single_proj = app
        .create_project(
            "Issue504_SingleLayer_StillCacheHit".to_string(),
            CanvasSpec {
                width: TEST_WIDTH,
                height: TEST_HEIGHT,
                fps: TEST_FPS,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create single layer project");
    let single_pid = single_proj.document.id;
    app.add_timeline_clip(
        &single_pid,
        "v1",
        make_clip("only_shared", "単独共有絵", &shared_art, 0, 2_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add single shared clip");
    let single_v1 = app
        .render_timeline_frame(&single_pid, 500, None)
        .expect("prime single-slot STILL_IMAGE_CACHE with Red");
    assert!(is_red_dominant(mean_center_rgb(&decode_png_rgba(
        &single_v1.bytes
    ))));

    // 3. Overwrite shared_art.bmp with Version B (Vivid Blue) keeping EXACT same filename,
    //    exact same byte length, AND exact same mtime!
    overwrite_solid_bmp_preserving_size_and_mtime(&shared_art, [32, 80, 230]);

    // 3a. STILL_IMAGE_CACHE direct same-slot hit MUST immediately reflect Blue!
    let single_v2 = app
        .render_timeline_frame(&single_pid, 500, None)
        .expect("direct STILL_IMAGE_CACHE hit after same-size same-mtime overwrite");
    assert!(
        is_blue_dominant(mean_center_rgb(&decode_png_rgba(&single_v2.bytes))),
        "STILL_IMAGE_CACHE served stale Red on direct same-slot hit after same-size same-mtime overwrite!"
    );
    let immediate_png = app
        .render_timeline_frame(&pid, 500, None)
        .expect("render multi-track still immediately after overwrite");
    assert!(
        is_blue_dominant(mean_center_rgb(&decode_png_rgba(&immediate_png.bytes))),
        "multi-track render served stale Red after same-size same-mtime overwrite!"
    );

    // 3b. Selective invalidation analysis: ONLY segments [0, 14, 15, 29] invalidated; 26 reused!
    let shared_path_str = shared_art.to_string_lossy().to_string();
    let inv_report = app
        .analyze_preview_cache_invalidation(
            &pid,
            &plan_recovered,
            Some("full"),
            std::slice::from_ref(&shared_path_str),
        )
        .expect("analyze selective invalidation");
    assert_eq!(inv_report.invalidated_indices, vec![0, 14, 15, 29]);
    assert_eq!(inv_report.reused_indices.len(), 26);
    assert_eq!(inv_report.stale_hash_count, 0);
    assert!(inv_report.cache_hit_ratio >= 0.85);
    assert_eq!(
        inv_report.impacted_by_source.get(&shared_path_str),
        Some(&vec![0, 14, 15, 29])
    );

    let plan_dirty = app
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect dirty plan");
    assert_eq!(plan_dirty.ready_count, 26);
    for &idx in &[0_usize, 14, 15, 29] {
        assert_eq!(
            plan_dirty.segments[idx].state,
            PreviewCacheSegmentState::Pending
        );
    }

    // 4. Rebuild ONLY the 4 dirty segments and random-scrub Opening / Ending / Middle / Unrelated!
    let plan_v2 = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("rebuild 4 dirty segments");
    assert_eq!(plan_v2.ready_count, 30);

    let scrub_order = [
        (500_u32, true),
        (59_000, true),
        (29_700, true),
        (10_500, false),
        (30_300, true),
        (44_500, false),
        (500, true),
        (59_000, true),
        (29_700, true),
        (30_300, true),
    ];
    let mut observed_hashes: BTreeMap<u32, String> = BTreeMap::new();
    let mut stale_frames = 0_u32;
    for (t_ms, expect_blue) in scrub_order {
        let (seg_idx, seg_hash, frame) = extract_frame_from_cache_plan(&app, &pid, &plan_v2, t_ms);
        observed_hashes.insert(seg_idx, seg_hash);
        let rgb = mean_center_rgb(&frame);
        if expect_blue {
            if !is_blue_dominant(rgb) {
                stale_frames += 1;
            }
            assert!(
                is_blue_dominant(rgb),
                "stale/wrong frame at {t_ms}ms after scrub: rgb={rgb:?}"
            );
        } else {
            assert!(
                is_neutral_gray(rgb),
                "unrelated segment at {t_ms}ms corrupted: rgb={rgb:?}"
            );
            let baseline = if t_ms == 10_500 {
                &unrelated_10s_before
            } else {
                &unrelated_44s_before
            };
            assert!(
                compute_psnr_db(baseline, &frame) >= 40.0,
                "unrelated segment pixels changed at {t_ms}ms"
            );
        }
    }
    assert_eq!(stale_frames, 0);
    let staleness = PreviewCachePlanner::verify_no_stale_segments(&plan_v2, &observed_hashes, 20);
    assert!(staleness.is_clean);
    assert_eq!(staleness.stale_frame_count, 0);
}

#[test]
fn scenario_2_five_path_version_parity_and_av_cue_sync_across_three_points() {
    if !is_media_binary_available(MediaBinary::Ffmpeg) {
        eprintln!("skipping scenario 2: ffmpeg unavailable");
        return;
    }

    let tmp = TempDirGuard(unique_temp_dir("s2_five_paths_av"));
    let fixtures = tmp.0.join("fixtures");
    let cache_dir = tmp.0.join("cache");
    fs::create_dir_all(&fixtures).expect("fixtures dir");

    let bg_dark = fixtures.join("bg_dark.bmp");
    let ver_a_red = fixtures.join("ver_a_red.bmp");
    let ver_b_blue = fixtures.join("ver_b_blue.bmp");
    let flash_white = fixtures.join("flash_white.bmp");
    let beep_wav = fixtures.join("beep_1khz.wav");
    write_solid_bmp(&bg_dark, TEST_WIDTH, TEST_HEIGHT, [42, 46, 52]);
    write_solid_bmp(&ver_a_red, TEST_WIDTH, TEST_HEIGHT, [225, 32, 32]);
    write_solid_bmp(&ver_b_blue, TEST_WIDTH, TEST_HEIGHT, [32, 80, 230]);
    write_solid_bmp(&flash_white, TEST_WIDTH, TEST_HEIGHT, [248, 248, 248]);
    write_pcm_wav(&beep_wav, 200, 1_000.0, 0.75);

    let app = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let created = app
        .create_project(
            "Issue504_FivePaths_AV".to_string(),
            CanvasSpec {
                width: TEST_WIDTH,
                height: TEST_HEIGHT,
                fps: TEST_FPS,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create 10s project");
    let pid = created.document.id;

    app.add_timeline_track(
        &pid,
        "v3".to_string(),
        "合図フラッシュ".to_string(),
        TrackKind::Video,
        "test",
    )
    .expect("add v3");

    // Base 10s background on v1.
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("bg_base", "背景", &bg_dark, 0, 10_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add bg");

    // Shared compound clip placed at Opening (0..1s), Middle (4..5s), Ending (8..9s).
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("shared_leaf", "共有絵", &ver_a_red, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add shared leaf");
    let (_, cmp_def) = app
        .create_compound_clip(
            &pid,
            CreateCompoundClipSpec {
                compound_id: Some("cmp_shared_scene".to_string()),
                name: Some("共有シーン".to_string()),
                selections: vec![CompoundClipSelectionRef {
                    track_id: "v2".to_string(),
                    clip_id: "shared_leaf".to_string(),
                }],
            },
            "test",
        )
        .expect("create shared compound");
    for (idx, start_ms) in [(1, 4_000_u32), (2, 8_000_u32)] {
        app.place_compound_clip_reference(
            &pid,
            PlaceCompoundReferenceSpec {
                compound_id: cmp_def.id.clone(),
                target_track_id: "v2".to_string(),
                start_ms,
                clip_id: Some(format!("shared_ref_{idx}")),
                name: Some(format!("共有配置 {idx}")),
                ..Default::default()
            },
            "test",
        )
        .expect("place shared compound ref");
    }

    // 3 A/V cue points (Opening 1000ms, Middle 5000ms, Ending 9000ms): White flash + 1kHz Beep.
    let cue_points = [1_000_u32, 5_000, 9_000];
    for (i, &cue_ms) in cue_points.iter().enumerate() {
        app.add_timeline_clip(
            &pid,
            "v3",
            make_clip(
                &format!("flash_{i}"),
                "白フラッシュ",
                &flash_white,
                cue_ms,
                200,
            ),
            ClipPlacementMode::Exact,
            "test",
        )
        .expect("add flash");
        app.add_timeline_clip(
            &pid,
            "a_sfx",
            make_clip(&format!("beep_{i}"), "ビープ音", &beep_wav, cue_ms, 200),
            ClipPlacementMode::Exact,
            "test",
        )
        .expect("add beep");
    }

    // Verify ClipDecodeCacheKey invalidates on same-size, same-mtime WAV overwrite!
    let pcm_with_beep = render_full_preview_mono_pcm(&app, &pid, 2_000);
    assert!(
        detect_beep_onset_ms(&pcm_with_beep, 1_000).is_some(),
        "initial 1kHz beep must be detected"
    );
    overwrite_wav_preserving_size_and_mtime(&beep_wav, 200, 0.0, 0.0); // silent, exact same size+mtime
    let pcm_silent = render_full_preview_mono_pcm(&app, &pid, 2_000);
    assert!(
        detect_beep_onset_ms(&pcm_silent, 1_000).is_none(),
        "audio decode cache served stale beep after same-size same-mtime overwrite!"
    );
    overwrite_wav_preserving_size_and_mtime(&beep_wav, 200, 1_000.0, 0.75); // restore beep

    // Pre-build Version A (Red) cache so Undo Path (a) tests existing cache reuse.
    let plan_ver_a = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("build Version A cache");
    assert_eq!(plan_ver_a.ready_count, 5);

    // Swap shared compound visual from Version A (Red) -> Version B (Blue).
    let leaf_track_id = cmp_def.tracks[0].id.clone();
    let leaf_clip_id = cmp_def.tracks[0].clips[0].id.clone();
    app.update_compound_nested_clip(
        &pid,
        &cmp_def.id,
        &leaf_track_id,
        &leaf_clip_id,
        NestedClipPatch {
            source_path: Some(ver_b_blue.to_string_lossy().to_string()),
            ..Default::default()
        },
        "test",
    )
    .expect("swap shared nested clip to Version B (Blue)");

    let sample_points = [500_u32, 4_500, 8_500];

    // ---- Path 1: First playback (uncached PNG + preview audio PCM) ----
    let mut path1_frames = Vec::new();
    for &t_ms in &sample_points {
        let rendered = app
            .render_timeline_frame(&pid, t_ms, None)
            .expect("path 1 frame");
        let img = decode_png_rgba(&rendered.bytes);
        assert!(
            is_blue_dominant(mean_center_rgb(&img)),
            "Path 1 must be Blue at {t_ms}ms"
        );
        path1_frames.push(img);
    }
    let path1_pcm = render_full_preview_mono_pcm(&app, &pid, 10_000);
    for &cue_ms in &cue_points {
        let before_flash = decode_png_rgba(
            &app.render_timeline_frame(&pid, cue_ms - 100, None)
                .expect("before flash")
                .bytes,
        );
        let at_flash = decode_png_rgba(
            &app.render_timeline_frame(&pid, cue_ms, None)
                .expect("at flash")
                .bytes,
        );
        assert!(!is_white_flash(mean_center_rgb(&before_flash)));
        assert!(is_white_flash(mean_center_rgb(&at_flash)));
        let onset = detect_beep_onset_ms(&path1_pcm, cue_ms).expect("Path 1 beep onset");
        assert!(
            onset.abs_diff(cue_ms) <= 100,
            "Path 1 A/V mismatch at {cue_ms}ms: audio onset {onset}ms"
        );
    }

    // ---- Path 2: Repeat playback (built preview cache + 2 scrub passes) ----
    let plan_ver_b = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("build Version B cache");
    assert_eq!(plan_ver_b.ready_count, 5);
    let mut path2_min_psnr = f64::INFINITY;
    for _pass in 0..2 {
        for (i, &t_ms) in sample_points.iter().enumerate() {
            let (_, _, img) = extract_frame_from_cache_plan(&app, &pid, &plan_ver_b, t_ms);
            assert!(
                is_blue_dominant(mean_center_rgb(&img)),
                "Path 2 must be Blue at {t_ms}ms"
            );
            path2_min_psnr = path2_min_psnr.min(compute_psnr_db(&path1_frames[i], &img));
        }
        for &cue_ms in &cue_points {
            let (_, _, at_flash) = extract_frame_from_cache_plan(&app, &pid, &plan_ver_b, cue_ms);
            assert!(is_white_flash(mean_center_rgb(&at_flash)));
        }
    }
    assert!(
        path2_min_psnr >= 30.0,
        "Path 2 vs Path 1 PSNR too low: {path2_min_psnr:.2} dB"
    );

    // ---- Path 3: Reopen (.sht save -> brand-new ShitateyaApp sharing SAME cache_dir) ----
    let sht_path = tmp.0.join("project_ver_b.sht");
    let sht_path_str = sht_path.to_string_lossy().to_string();
    app.save_project_to_path(&pid, &sht_path_str)
        .expect("save .sht");
    let app_reopen = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let reopened = app_reopen
        .open_project_from_path(&sht_path_str, "test")
        .expect("open .sht in fresh instance");
    let pid_reopen = reopened.document.id;
    let plan_reopen = app_reopen
        .inspect_preview_cache(&pid_reopen, Some("full"))
        .expect("inspect reopened cache");
    assert_eq!(
        plan_reopen.ready_count, 5,
        "reopened instance sharing cache_dir must hit valid Version B cache"
    );
    for (i, &t_ms) in sample_points.iter().enumerate() {
        let (_, _, img) =
            extract_frame_from_cache_plan(&app_reopen, &pid_reopen, &plan_reopen, t_ms);
        assert!(
            is_blue_dominant(mean_center_rgb(&img)),
            "Path 3 must be Blue at {t_ms}ms"
        );
        assert!(compute_psnr_db(&path1_frames[i], &img) >= 30.0);
    }
    // Verify Path 3 (Reopen) 3-point A/V cue alignment (flash + 1kHz preview PCM beep).
    let path3_pcm = render_full_preview_mono_pcm(&app_reopen, &pid_reopen, 10_000);
    for &cue_ms in &cue_points {
        let (_, _, at_flash) =
            extract_frame_from_cache_plan(&app_reopen, &pid_reopen, &plan_reopen, cue_ms);
        assert!(
            is_white_flash(mean_center_rgb(&at_flash)),
            "Path 3 flash missing at {cue_ms}ms"
        );
        let onset = detect_beep_onset_ms(&path3_pcm, cue_ms).expect("Path 3 beep onset");
        assert!(
            onset.abs_diff(cue_ms) <= 100,
            "Path 3 A/V mismatch at {cue_ms}ms: audio onset {onset}ms"
        );
    }

    // Reopen edge case: external same-size same-mtime overwrite while project was closed!
    overwrite_solid_bmp_preserving_size_and_mtime(&ver_b_blue, [32, 220, 64]); // Version C: Green
    let app_reopen_after_ext =
        ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let reopened_ext = app_reopen_after_ext
        .open_project_from_path(&sht_path_str, "test")
        .expect("open .sht after external overwrite");
    let plan_after_ext = app_reopen_after_ext
        .inspect_preview_cache(&reopened_ext.document.id, Some("full"))
        .expect("inspect after closed-time overwrite");
    assert_eq!(
        plan_after_ext.ready_count, 2,
        "segments [0, 2, 4] must invalidate on reopen after closed-time same-size same-mtime overwrite"
    );
    let png_ext = decode_png_rgba(
        &app_reopen_after_ext
            .render_timeline_frame(&reopened_ext.document.id, 4_500, None)
            .expect("render reopened external overwrite")
            .bytes,
    );
    assert!(is_green_dominant(mean_center_rgb(&png_ext)));
    // Restore ver_b_blue back to Blue for Path 4 export check.
    overwrite_solid_bmp_preserving_size_and_mtime(&ver_b_blue, [32, 80, 230]);

    // ---- Path 4: Final MP4 Export (Real pixels + Real extracted PCM A/V sync) ----
    let export_mp4_b = tmp.0.join("export_ver_b.mp4");
    app.export_video(
        &pid,
        &VideoExportSpec {
            output_path: export_mp4_b.to_string_lossy().to_string(),
            width: TEST_WIDTH,
            height: TEST_HEIGHT,
            fps: TEST_FPS,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
    )
    .expect("export Version B MP4");

    let mut path4_min_psnr = f64::INFINITY;
    for (i, &t_ms) in sample_points.iter().enumerate() {
        let frame = extract_mp4_frame_rgba(&export_mp4_b, t_ms);
        assert!(
            is_blue_dominant(mean_center_rgb(&frame)),
            "Path 4 export must be Blue at {t_ms}ms"
        );
        path4_min_psnr = path4_min_psnr.min(compute_psnr_db(&path1_frames[i], &frame));
    }
    assert!(
        path4_min_psnr >= 30.0,
        "Path 4 Export vs Path 1 PSNR too low: {path4_min_psnr:.2} dB"
    );

    let export_pcm_b = extract_mp4_audio_mono_f32(&export_mp4_b);
    for &cue_ms in &cue_points {
        let before_flash = extract_mp4_frame_rgba(&export_mp4_b, cue_ms - 100);
        let at_flash = extract_mp4_frame_rgba(&export_mp4_b, cue_ms);
        assert!(!is_white_flash(mean_center_rgb(&before_flash)));
        assert!(is_white_flash(mean_center_rgb(&at_flash)));
        let onset = detect_beep_onset_ms(&export_pcm_b, cue_ms).expect("Path 4 beep onset");
        assert!(
            onset.abs_diff(cue_ms) <= 100,
            "Path 4 MP4 A/V mismatch at {cue_ms}ms: audio onset {onset}ms"
        );
    }

    // ---- Path 5: Undo (a) with Version A cache retained on disk, and (b) after pruning cache ----
    app.undo(&pid, "test")
        .expect("undo back to Version A (retained cache)");
    let plan_undo_retained = app
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect after undo (retained)");
    assert_eq!(
        plan_undo_retained.ready_count, 5,
        "retained Version A cache should hit immediately"
    );
    for &t_ms in &sample_points {
        let png = decode_png_rgba(
            &app.render_timeline_frame(&pid, t_ms, None)
                .expect("undo png")
                .bytes,
        );
        let (_, _, cached) = extract_frame_from_cache_plan(&app, &pid, &plan_undo_retained, t_ms);
        assert!(is_red_dominant(mean_center_rgb(&png)));
        assert!(is_red_dominant(mean_center_rgb(&cached)));
    }

    // (b) Redo -> prune orphans (removes Version A MP4s!) -> Undo -> must rebuild cleanly to Red!
    app.redo(&pid, "test").expect("redo to Version B");
    let prune_res = app
        .prune_preview_cache(&pid, Some("full"), 512 * 1024 * 1024)
        .expect("prune old Version A cache files");
    assert!(
        prune_res.removed_files >= 3,
        "Version A segments must have been pruned"
    );

    app.undo(&pid, "test")
        .expect("undo back to Version A (pruned cache)");
    let plan_undo_pruned = app
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect after undo (pruned)");
    assert_eq!(
        plan_undo_pruned.ready_count, 2,
        "after pruning, undone segments [0, 2, 4] must be Pending, unrelated [1, 3] remain Ready"
    );
    let plan_undo_rebuilt = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("rebuild undone segments");
    assert_eq!(plan_undo_rebuilt.ready_count, 5);

    let export_mp4_undo = tmp.0.join("export_undo_ver_a.mp4");
    app.export_video(
        &pid,
        &VideoExportSpec {
            output_path: export_mp4_undo.to_string_lossy().to_string(),
            width: TEST_WIDTH,
            height: TEST_HEIGHT,
            fps: TEST_FPS,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
    )
    .expect("export Undo Version A MP4");
    let export_pcm_undo = extract_mp4_audio_mono_f32(&export_mp4_undo);
    for &t_ms in &sample_points {
        let png = decode_png_rgba(
            &app.render_timeline_frame(&pid, t_ms, None)
                .expect("undo png2")
                .bytes,
        );
        let (_, _, cached) = extract_frame_from_cache_plan(&app, &pid, &plan_undo_rebuilt, t_ms);
        let exported = extract_mp4_frame_rgba(&export_mp4_undo, t_ms);
        assert!(is_red_dominant(mean_center_rgb(&png)));
        assert!(is_red_dominant(mean_center_rgb(&cached)));
        assert!(is_red_dominant(mean_center_rgb(&exported)));
        assert!(compute_psnr_db(&png, &exported) >= 30.0);
    }
    for &cue_ms in &cue_points {
        let onset = detect_beep_onset_ms(&export_pcm_undo, cue_ms).expect("Undo MP4 beep onset");
        assert!(onset.abs_diff(cue_ms) <= 100);
    }
    eprintln!(
        "[Issue #504] 5-path parity PASSED: Path2_vs_1_PSNR={path2_min_psnr:.2}dB Path4_vs_1_PSNR={path4_min_psnr:.2}dB"
    );
}

fn run_profile_benchmark(
    label: &str,
    duration_sec: u32,
    budgets: CacheBudgetThresholds,
) -> shitateya_core::features::timeline::domain::CacheBenchmarkReport {
    let tmp = TempDirGuard(unique_temp_dir(label));
    let fixtures = tmp.0.join("fixtures");
    let cache_dir = tmp.0.join("cache");
    fs::create_dir_all(&fixtures).expect("fixtures dir");

    let bg_gray = fixtures.join("bg.bmp");
    let shared_art = fixtures.join("shared.bmp");
    write_solid_bmp(&bg_gray, TEST_WIDTH, TEST_HEIGHT, [48, 52, 60]);
    write_solid_bmp(&shared_art, TEST_WIDTH, TEST_HEIGHT, [225, 32, 32]);

    let app = ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(&cache_dir);
    let created = app
        .create_project(
            format!("Issue504_Bench_{label}"),
            CanvasSpec {
                width: TEST_WIDTH,
                height: TEST_HEIGHT,
                fps: TEST_FPS,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create bench project");
    let pid = created.document.id;

    let total_segments = duration_sec / 2;
    for seg_idx in 0..total_segments {
        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip(
                &format!("bg_{seg_idx:02}"),
                "背景",
                &bg_gray,
                seg_idx * 2_000,
                2_000,
            ),
            ClipPlacementMode::Exact,
            "test",
        )
        .expect("add bg");
    }
    // Place shared art at opening and ending (2 segments out of total_segments).
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("shared_0", "共有冒頭", &shared_art, 0, 2_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add opening shared");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip(
            "shared_end",
            "共有終盤",
            &shared_art,
            (duration_sec - 2) * 1_000,
            2_000,
        ),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add ending shared");

    // ---- Baseline BEFORE (Cold cache full build + full export) ----
    let t_before_wait = Instant::now();
    let plan_before = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("baseline full cache build");
    let before_wait_ms = t_before_wait.elapsed().as_secs_f64() * 1_000.0;
    let probe_times = [500_u32, (duration_sec * 500), (duration_sec - 1) * 1_000];
    let mut before_dropped_frames = 0_u32;
    for &t_ms in &probe_times {
        let ready = plan_before
            .segments
            .iter()
            .find(|s| t_ms >= s.start_ms && t_ms < s.end_ms)
            .is_some_and(|s| s.state == PreviewCacheSegmentState::Ready);
        if !ready {
            before_dropped_frames += 1;
        }
    }
    let before_rss_mb = app.measure_process_rss_mb();

    let t_before_export = Instant::now();
    let export_before_path = tmp.0.join("before.mp4");
    app.export_video(
        &pid,
        &VideoExportSpec {
            output_path: export_before_path.to_string_lossy().to_string(),
            width: TEST_WIDTH,
            height: TEST_HEIGHT,
            fps: TEST_FPS,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
    )
    .expect("baseline export");
    let before_export_ms = t_before_export.elapsed().as_secs_f64() * 1_000.0;

    let before_sample = CacheMetricsSample {
        label: "修正前（初回フル生成）".to_string(),
        display_wait_ms: before_wait_ms,
        dropped_frames: before_dropped_frames,
        peak_memory_mb: before_rss_mb,
        export_duration_ms: before_export_ms,
        cached_segment_hits: 0,
        rendered_segment_count: plan_before.total_count,
        total_segment_count: plan_before.total_count,
    };

    // ---- AFTER (Overwrite shared art with same size/mtime -> incremental rebuild) ----
    overwrite_solid_bmp_preserving_size_and_mtime(&shared_art, [32, 80, 230]);
    let plan_dirty = app
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect dirty");
    let cached_hits = plan_dirty.ready_count;
    let dirty_count = plan_dirty
        .total_count
        .saturating_sub(plan_dirty.ready_count);

    let t_after_wait = Instant::now();
    let plan_after = app
        .render_preview_cache_blocking(&pid, Some("full"), Some(0))
        .expect("incremental cache build");
    let after_wait_ms = t_after_wait.elapsed().as_secs_f64() * 1_000.0;

    // Simulate real playback scrub across opening / middle / ending segments to count real frame drops & stale frames.
    let mut dropped_frames = 0_u32;
    let mut stale_frames = 0_u32;
    for (idx, &t_ms) in probe_times.iter().enumerate() {
        let seg = plan_after
            .segments
            .iter()
            .find(|s| t_ms >= s.start_ms && t_ms < s.end_ms);
        let Some(seg) = seg else {
            dropped_frames += 1;
            continue;
        };
        if seg.state != PreviewCacheSegmentState::Ready {
            dropped_frames += 1;
            continue;
        }
        let (_, _, frame) = extract_frame_from_cache_plan(&app, &pid, &plan_after, t_ms);
        let rgb = mean_center_rgb(&frame);
        let expect_blue = idx == 0 || idx == 2;
        if expect_blue && !is_blue_dominant(rgb) {
            stale_frames += 1;
        }
    }
    let after_rss_mb = app.measure_process_rss_mb();

    let t_after_export = Instant::now();
    let export_after_path = tmp.0.join("after.mp4");
    app.export_video(
        &pid,
        &VideoExportSpec {
            output_path: export_after_path.to_string_lossy().to_string(),
            width: TEST_WIDTH,
            height: TEST_HEIGHT,
            fps: TEST_FPS,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
    )
    .expect("after export");
    let after_export_ms = t_after_export.elapsed().as_secs_f64() * 1_000.0;

    let after_sample = CacheMetricsSample {
        label: "修正後（部分無効化・再利用）".to_string(),
        display_wait_ms: after_wait_ms,
        dropped_frames,
        peak_memory_mb: after_rss_mb,
        export_duration_ms: after_export_ms,
        cached_segment_hits: cached_hits,
        rendered_segment_count: dirty_count,
        total_segment_count: plan_after.total_count,
    };

    PreviewCachePlanner::evaluate_benchmark_report(
        label,
        duration_sec * 1_000,
        TEST_WIDTH,
        TEST_HEIGHT,
        TEST_FPS,
        before_sample,
        after_sample,
        budgets,
        stale_frames,
    )
}

#[test]
fn scenario_3_short_and_long_benchmark_comparison_and_budget_evaluation() {
    if !is_media_binary_available(MediaBinary::Ffmpeg) {
        eprintln!("skipping scenario 3: ffmpeg unavailable");
        return;
    }

    // 1. Short-form (10s = 5 segments)
    let short_report = run_profile_benchmark(
        "short_form",
        10,
        CacheBudgetThresholds::default_short_form(),
    );
    eprintln!(
        "[Issue #504][Short 10s] before_wait={:.1}ms after_wait={:.1}ms drops={} rss={:.1}MB export={:.1}ms hit={:.1}% passed={} summary={}",
        short_report.before.display_wait_ms,
        short_report.after.display_wait_ms,
        short_report.after.dropped_frames,
        short_report.after.peak_memory_mb,
        short_report.after.export_duration_ms,
        short_report.after.cache_hit_ratio() * 100.0,
        short_report.passed,
        short_report.summary_ja
    );
    assert!(short_report.before.peak_memory_mb > 0.0);
    assert!(short_report.after.peak_memory_mb > 0.0);
    assert_eq!(short_report.stale_frame_count, 0);
    assert!(
        short_report.passed,
        "Short-form benchmark failed budget: {}",
        short_report.summary_ja
    );

    // 2. Long-form (60s = 30 segments)
    let long_report =
        run_profile_benchmark("long_form", 60, CacheBudgetThresholds::default_long_form());
    eprintln!(
        "[Issue #504][Long 60s] before_wait={:.1}ms after_wait={:.1}ms drops={} rss={:.1}MB export={:.1}ms hit={:.1}% passed={} summary={}",
        long_report.before.display_wait_ms,
        long_report.after.display_wait_ms,
        long_report.after.dropped_frames,
        long_report.after.peak_memory_mb,
        long_report.after.export_duration_ms,
        long_report.after.cache_hit_ratio() * 100.0,
        long_report.passed,
        long_report.summary_ja
    );
    assert!(long_report.after.peak_memory_mb > 0.0);
    assert_eq!(long_report.stale_frame_count, 0);
    assert!(
        long_report.after.cache_hit_ratio() >= 0.90,
        "60s timeline should reuse 28/30 (>= 90%) segments, got {:.1}%",
        long_report.after.cache_hit_ratio() * 100.0
    );
    assert!(
        long_report.passed,
        "Long-form benchmark failed budget: {}",
        long_report.summary_ja
    );

    // 3. Negative verification: exceeding budget or detecting 1 stale frame must fail verdict!
    let mut bad_after = long_report.after.clone();
    bad_after.display_wait_ms = 9_500.0;
    let overrun_report = PreviewCachePlanner::evaluate_benchmark_report(
        "long_form",
        60_000,
        TEST_WIDTH,
        TEST_HEIGHT,
        TEST_FPS,
        long_report.before.clone(),
        bad_after,
        CacheBudgetThresholds::default_long_form(),
        1,
    );
    assert!(!overrun_report.passed);
    assert!(overrun_report.summary_ja.contains("古い絵 1 コマ"));
    assert!(overrun_report.summary_ja.contains("表示待ち時間"));
}
