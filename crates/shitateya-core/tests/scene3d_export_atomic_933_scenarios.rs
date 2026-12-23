use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::features::scene3d::adapters::{
    FfmpegScene3DVideoAdapter, FsScene3DAssetAdapter,
};
use shitateya_core::features::scene3d::application::ports::{
    Scene3DAssetPort, Scene3DVideoExportPort, VideoEncodeRequest, VideoExportFormat,
};
use shitateya_core::features::scene3d::domain::{AlphaMode, RgbaImageBuffer};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_933_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let mut pixels = Vec::with_capacity((width * height * 4) as usize);
    for _ in 0..(width * height) {
        pixels.extend_from_slice(&rgba);
    }
    let buffer =
        RgbaImageBuffer::from_raw_rgba(width, height, pixels, AlphaMode::Straight).expect("buffer");
    FsScene3DAssetAdapter
        .write_png(&path.to_string_lossy(), &buffer)
        .expect("write png");
}

fn list_tmp_files(dir: &Path, marker: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).expect("read dir").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(marker) {
            found.push(name);
        }
    }
    found.sort();
    found
}

#[test]
fn scene3d_export_avoids_temp_collisions_and_replaces_video_atomically_933() {
    if !FfmpegScene3DVideoAdapter::is_ffmpeg_available() {
        eprintln!("SKIP: ffmpeg not available");
        return;
    }

    let video = FfmpegScene3DVideoAdapter;
    let pid = std::process::id();

    // 1. 同名の一時作業ディレクトリが既に存在する場合でも再利用せず既存中身を保護する
    let colliding_dir = std::env::temp_dir().join(format!("shitateya_scene3d_export_{pid}_1"));
    let _colliding_guard = DirGuard(colliding_dir.clone());
    fs::create_dir_all(&colliding_dir).expect("pre-create colliding temp dir");
    let sentinel_path = colliding_dir.join("sentinel.txt");
    let sentinel_bytes = b"UNRELATED_EXISTING_DATA";
    fs::write(&sentinel_path, sentinel_bytes).expect("write sentinel");

    let created_dir = video
        .create_temp_sequence_dir("scene3d_export")
        .expect("create exclusive temp sequence dir");
    let created_path = PathBuf::from(&created_dir);
    let _created_guard = DirGuard(created_path.clone());

    assert_ne!(
        created_path, colliding_dir,
        "create_temp_sequence_dir must not reuse a pre-existing directory"
    );
    assert!(
        sentinel_path.is_file(),
        "pre-existing sentinel file must remain intact after creating temp dir"
    );

    video.cleanup_temp_sequence_dir(&created_dir);
    assert_eq!(
        fs::read(&sentinel_path).expect("read sentinel after cleanup"),
        sentinel_bytes,
        "cleaning up the newly created temp dir must not delete the pre-existing directory"
    );

    // 2. 途中失敗するエンコードで既存の正常動画が破損・消失せず、一時残骸も残らない
    let ws = create_isolated_test_dir("ws");
    let frames_bad = ws.0.join("frames_bad");
    fs::create_dir_all(&frames_bad).expect("create frames_bad");
    write_solid_png(
        &frames_bad.join("frame_000001.png"),
        64,
        64,
        [24, 128, 220, 255],
    );
    fs::write(frames_bad.join("frame_000002.png"), b"CORRUPTED_PNG_BYTES")
        .expect("write corrupt frame");

    let out_fail_dir = ws.0.join("out_fail");
    fs::create_dir_all(&out_fail_dir).expect("create out_fail");
    let existing_video = out_fail_dir.join("existing.mp4");
    let original_bytes = b"VALID_PREVIOUS_VIDEO_CONTENT";
    fs::write(&existing_video, original_bytes).expect("write existing video");

    let fail_req = VideoEncodeRequest {
        frames_dir: frames_bad.to_string_lossy().into_owned(),
        frame_pattern: "frame_%06d.png".to_string(),
        output_path: existing_video.to_string_lossy().into_owned(),
        fps: 4,
        format: VideoExportFormat::Mp4H264,
    };
    let fail_res = video.encode_image_sequence(&fail_req);
    assert!(
        fail_res.is_err(),
        "encode with corrupted frame must return an error"
    );
    assert_eq!(
        fs::read(&existing_video).expect("read existing video after failure"),
        original_bytes,
        "existing valid video must remain byte-for-byte intact when encode fails"
    );
    assert!(
        list_tmp_files(&out_fail_dir, ".shitateya-tmp-").is_empty(),
        "no partial temporary output files may remain after failure"
    );

    // 3. 出力フォルダ内に同名の一時ファイルが既にあっても上書き・削除せず別名で正常完了する
    let frames_ok = ws.0.join("frames_ok");
    fs::create_dir_all(&frames_ok).expect("create frames_ok");
    write_solid_png(
        &frames_ok.join("frame_000001.png"),
        64,
        64,
        [240, 80, 60, 255],
    );
    write_solid_png(
        &frames_ok.join("frame_000002.png"),
        64,
        64,
        [60, 180, 120, 200],
    );

    let out_collision_dir = ws.0.join("out_collision");
    fs::create_dir_all(&out_collision_dir).expect("create out_collision");
    let collision_output = out_collision_dir.join("safe.mp4");
    let foreign_bytes = b"FOREIGN_TEMP_FILE_CONTENT";
    let mut precreated_tmps = Vec::new();
    for seq in 0..=5u64 {
        let name = format!(".safe.mp4.shitateya-tmp-{pid}-{seq}.mp4");
        fs::write(out_collision_dir.join(&name), foreign_bytes).expect("write foreign tmp");
        precreated_tmps.push(name);
    }
    precreated_tmps.sort();

    let collision_req = VideoEncodeRequest {
        frames_dir: frames_ok.to_string_lossy().into_owned(),
        frame_pattern: "frame_%06d.png".to_string(),
        output_path: collision_output.to_string_lossy().into_owned(),
        fps: 4,
        format: VideoExportFormat::Mp4H264,
    };
    video
        .encode_image_sequence(&collision_req)
        .expect("encode with pre-existing sibling temp files must succeed");
    let mp4_bytes = fs::read(&collision_output).expect("read collision output mp4");
    assert!(mp4_bytes.len() > 16, "exported MP4 must be non-empty");
    assert_eq!(
        &mp4_bytes[4..8],
        b"ftyp",
        "exported MP4 must contain ftyp header"
    );
    assert_eq!(
        list_tmp_files(&out_collision_dir, ".shitateya-tmp-"),
        precreated_tmps,
        "only pre-existing foreign temp files should remain"
    );
    for name in &precreated_tmps {
        assert_eq!(
            fs::read(out_collision_dir.join(name)).expect("read foreign tmp"),
            foreign_bytes,
            "pre-existing foreign temp file {name} must remain untouched"
        );
    }

    // 4. 正常な MP4 および透過対応 WebM 書き出しが成功し余計な一時ファイルが残らない
    let out_happy_dir = ws.0.join("out_happy");
    fs::create_dir_all(&out_happy_dir).expect("create out_happy");
    let happy_mp4 = out_happy_dir.join("happy.mp4");
    video
        .encode_image_sequence(&VideoEncodeRequest {
            frames_dir: frames_ok.to_string_lossy().into_owned(),
            frame_pattern: "frame_%06d.png".to_string(),
            output_path: happy_mp4.to_string_lossy().into_owned(),
            fps: 4,
            format: VideoExportFormat::Mp4H264,
        })
        .expect("happy mp4 export");
    let happy_mp4_bytes = fs::read(&happy_mp4).expect("read happy mp4");
    assert!(happy_mp4_bytes.len() > 16);
    assert_eq!(&happy_mp4_bytes[4..8], b"ftyp");

    let happy_webm = out_happy_dir.join("happy.webm");
    video
        .encode_image_sequence(&VideoEncodeRequest {
            frames_dir: frames_ok.to_string_lossy().into_owned(),
            frame_pattern: "frame_%06d.png".to_string(),
            output_path: happy_webm.to_string_lossy().into_owned(),
            fps: 4,
            format: VideoExportFormat::WebmVp9Alpha,
        })
        .expect("happy webm export");
    let happy_webm_bytes = fs::read(&happy_webm).expect("read happy webm");
    assert!(happy_webm_bytes.len() > 16);
    assert_eq!(&happy_webm_bytes[0..4], &[0x1A, 0x45, 0xDF, 0xA3]);
    assert!(
        list_tmp_files(&out_happy_dir, ".shitateya-tmp-").is_empty(),
        "happy exports must leave no temporary output files"
    );
}
