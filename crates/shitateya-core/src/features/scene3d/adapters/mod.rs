use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::RgbaImage;

use crate::features::scene3d::application::ports::{
    Scene3DAssetPort, Scene3DVideoExportPort, VideoEncodeRequest, VideoExportFormat,
};
use crate::features::scene3d::domain::{AlphaMode, RgbaImageBuffer, Scene3DError};
use crate::media_binaries::{is_media_binary_available, media_command, MediaBinary};

static TEMP_DIR_SEQ: AtomicU64 = AtomicU64::new(1);
static TEMP_VIDEO_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TEMP_ATTEMPTS: usize = 1024;

struct TempOutputFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempOutputFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempOutputFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn reserve_temp_video_path(
    output: &Path,
    format: VideoExportFormat,
) -> Result<TempOutputFileGuard, Scene3DError> {
    let parent = match output.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = output
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("scene3d");
    let ext = match format {
        VideoExportFormat::Mp4H264 => "mp4",
        VideoExportFormat::WebmVp9Alpha => "webm",
    };
    let pid = std::process::id();

    for _ in 0..MAX_EXCLUSIVE_TEMP_ATTEMPTS {
        let seq = TEMP_VIDEO_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}.{ext}"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => {
                drop(file);
                return Ok(TempOutputFileGuard::new(candidate));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(Scene3DError::ExportError(format!(
                    "failed to reserve temp video output '{}': {err}",
                    candidate.display()
                )));
            }
        }
    }

    Err(Scene3DError::ExportError(format!(
        "exhausted attempts to reserve a unique temp video output for '{}'",
        output.display()
    )))
}

/// Concrete filesystem and `image`-crate adapter for 3D asset reading and PNG I/O.
#[derive(Debug, Default, Clone, Copy)]
pub struct FsScene3DAssetAdapter;

impl Scene3DAssetPort for FsScene3DAssetAdapter {
    fn read_bytes(&self, path: &str) -> Result<Vec<u8>, Scene3DError> {
        let p = Path::new(path);
        if !p.is_file() {
            return Err(Scene3DError::AssetNotFound(format!(
                "file does not exist: {}",
                p.display()
            )));
        }
        fs::read(p).map_err(|err| {
            Scene3DError::ExportError(format!("failed to read '{}': {err}", p.display()))
        })
    }

    fn read_rgba_image(&self, path: &str) -> Result<RgbaImageBuffer, Scene3DError> {
        let p = Path::new(path);
        if !p.is_file() {
            return Err(Scene3DError::AssetNotFound(format!(
                "image file does not exist: {}",
                p.display()
            )));
        }
        let img = crate::shared::image_io::decode_image_file(p)
            .map_err(|err| {
                Scene3DError::RenderError(format!(
                    "failed to decode image '{}': {err}",
                    p.display()
                ))
            })?
            .to_rgba8();
        let (width, height) = img.dimensions();
        RgbaImageBuffer::from_raw_rgba(width, height, img.into_raw(), AlphaMode::Straight)
    }

    fn decode_image_bytes(&self, bytes: &[u8]) -> Option<RgbaImageBuffer> {
        let img = crate::shared::image_io::decode_image_bytes(bytes)
            .ok()?
            .to_rgba8();
        let (width, height) = img.dimensions();
        RgbaImageBuffer::from_raw_rgba(width, height, img.into_raw(), AlphaMode::Straight).ok()
    }

    fn write_png(&self, path: &str, buffer: &RgbaImageBuffer) -> Result<(), Scene3DError> {
        let out_path = Path::new(path);
        if let Some(parent) = out_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    Scene3DError::ExportError(format!(
                        "failed to create output directory '{}': {err}",
                        parent.display()
                    ))
                })?;
            }
        }

        let straight = buffer.to_straight_rgba();
        let rgba_img = RgbaImage::from_raw(straight.width, straight.height, straight.pixels)
            .ok_or_else(|| {
                Scene3DError::ExportError("invalid RGBA image buffer dimensions".to_string())
            })?;

        rgba_img.save(out_path).map_err(|err| {
            Scene3DError::ExportError(format!(
                "failed to write PNG '{}': {err}",
                out_path.display()
            ))
        })
    }
}

/// Concrete FFmpeg-backed adapter that encodes numbered 3D PNG sequences to MP4 or WebM (with alpha).
///
/// Resolves `ffmpeg` exclusively via `crate::media_binaries::media_command`.
#[derive(Debug, Default, Clone, Copy)]
pub struct FfmpegScene3DVideoAdapter;

impl FfmpegScene3DVideoAdapter {
    pub fn is_ffmpeg_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
    }
}

impl Scene3DVideoExportPort for FfmpegScene3DVideoAdapter {
    fn create_temp_sequence_dir(&self, label: &str) -> Result<String, Scene3DError> {
        let temp_root = std::env::temp_dir();
        let pid = std::process::id();
        for _ in 0..MAX_EXCLUSIVE_TEMP_ATTEMPTS {
            let seq = TEMP_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = temp_root.join(format!("shitateya_{label}_{pid}_{seq}"));
            match fs::create_dir(&dir) {
                Ok(()) => return Ok(dir.to_string_lossy().into_owned()),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(Scene3DError::ExportError(format!(
                        "failed to create temp sequence directory '{}': {err}",
                        dir.display()
                    )));
                }
            }
        }
        Err(Scene3DError::ExportError(format!(
            "exhausted attempts to create unique temp sequence directory for '{label}'"
        )))
    }

    fn cleanup_temp_sequence_dir(&self, dir: &str) {
        let _ = fs::remove_dir_all(dir);
    }

    fn encode_image_sequence(&self, request: &VideoEncodeRequest) -> Result<(), Scene3DError> {
        let output = Path::new(&request.output_path);
        if let Some(parent) = output.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    Scene3DError::ExportError(format!(
                        "failed to create video output directory '{}': {err}",
                        parent.display()
                    ))
                })?;
            }
        }

        let mut tmp_guard = reserve_temp_video_path(output, request.format)?;
        let input_pattern = Path::new(&request.frames_dir).join(&request.frame_pattern);
        let mut cmd = media_command(MediaBinary::Ffmpeg)
            .map_err(|err| Scene3DError::EngineUnavailable(err.to_string()))?;

        cmd.args([
            "-y",
            "-xerror",
            "-hide_banner",
            "-loglevel",
            "error",
            "-framerate",
            &request.fps.to_string(),
            "-i",
        ])
        .arg(&input_pattern);

        match request.format {
            VideoExportFormat::Mp4H264 => {
                cmd.args([
                    "-vf",
                    "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                ]);
            }
            VideoExportFormat::WebmVp9Alpha => {
                cmd.args([
                    "-c:v",
                    "libvpx-vp9",
                    "-pix_fmt",
                    "yuva420p",
                    "-auto-alt-ref",
                    "0",
                    "-b:v",
                    "0",
                    "-crf",
                    "30",
                ]);
            }
        }

        cmd.arg(&tmp_guard.path);

        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let result = cmd
            .output()
            .map_err(|err| Scene3DError::ExportError(format!("failed to invoke ffmpeg: {err}")))?;
        if !result.status.success() {
            let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
            return Err(Scene3DError::ExportError(format!(
                "ffmpeg 3D video export exited with {}: {stderr}",
                result.status
            )));
        }

        fs::rename(&tmp_guard.path, output).map_err(|err| {
            Scene3DError::ExportError(format!(
                "failed to finalize video output '{}': {err}",
                output.display()
            ))
        })?;
        tmp_guard.disarm();

        Ok(())
    }
}
