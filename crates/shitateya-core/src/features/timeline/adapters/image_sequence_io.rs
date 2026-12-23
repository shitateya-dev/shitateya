//! Filesystem I/O adapter for scanning and exporting transparent PNG image sequences (Issue #489).
//!
//! Uses the exact same [`TimelineFrameRendererPort`] and pure-domain
//! [`ImageSequenceClipSpec`] frame resolver as Preview PNG and FFmpeg MP4 export
//! to guarantee three-way pixel/alpha/position parity.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::features::timeline::application::ports::TimelineFrameRendererPort;
use crate::features::timeline::domain::{
    format_sequence_filename, is_png_filename, GapPolicy, ImageSequenceClipSpec,
    PngSequenceExportOutcome, PngSequenceExportSpec, TimelineError, TimelineSequence,
};

static TEMP_PNG_SEQ_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;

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

fn write_png_frame_atomically(dest_path: &Path, bytes: &[u8]) -> Result<(), TimelineError> {
    let parent = match dest_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = dest_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("frame.png");
    let pid = std::process::id();

    let (mut tmp_guard, mut file) = (|| {
        for _ in 0..MAX_EXCLUSIVE_TMP_ATTEMPTS {
            let seq = TEMP_PNG_SEQ_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
            let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}.png"));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => return Ok((TempOutputFileGuard::new(candidate), file)),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(TimelineError::Export(format!(
                        "透過PNGフレームの一時ファイル '{}' を作成できませんでした: {err}",
                        candidate.display()
                    )));
                }
            }
        }
        Err(TimelineError::Export(format!(
            "透過PNGフレーム '{}' 用の一時ファイルを確保できませんでした",
            dest_path.display()
        )))
    })()?;

    file.write_all(bytes)
        .and_then(|()| file.flush())
        .map_err(|err| {
            TimelineError::Export(format!(
                "透過PNGフレーム '{}' の書き込みに失敗しました: {err}",
                dest_path.display()
            ))
        })?;
    drop(file);

    fs::rename(&tmp_guard.path, dest_path).map_err(|err| {
        TimelineError::Export(format!(
            "透過PNGフレーム '{}' の差し替えに失敗しました: {err}",
            dest_path.display()
        ))
    })?;
    tmp_guard.disarm();
    Ok(())
}

/// Scans `dir` for `.png` files (non-recursive) and parses them into a numerically sorted
/// [`ImageSequenceClipSpec`] with missing-frame detection.
pub fn scan_png_sequence_directory(
    dir: &Path,
    gap_policy: GapPolicy,
    substitute_path: Option<String>,
) -> Result<ImageSequenceClipSpec, TimelineError> {
    if !dir.is_dir() {
        return Err(TimelineError::InvalidSpec(format!(
            "連番PNGのフォルダが見つかりません: {}",
            dir.display()
        )));
    }
    let entries = fs::read_dir(dir).map_err(|err| {
        TimelineError::Storage(format!(
            "連番PNGフォルダ '{}' を読み込めませんでした: {err}",
            dir.display()
        ))
    })?;

    let mut png_paths = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|err| {
            TimelineError::Storage(format!("フォルダ走査中にエラーが発生しました: {err}"))
        })?;
        let path = entry.path();
        if path.is_file() {
            let path_str = path.to_string_lossy().to_string();
            if is_png_filename(&path_str) {
                png_paths.push(path_str);
            }
        }
    }

    if png_paths.is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "フォルダ '{}' 内に PNG ファイルが見つかりません",
            dir.display()
        )));
    }

    ImageSequenceClipSpec::from_paths(&png_paths, gap_policy, substitute_path)
}

/// Validates that all required frame files (and substitute image when active) exist on disk.
pub fn validate_image_sequence_files_exist(
    spec: &ImageSequenceClipSpec,
) -> Result<(), TimelineError> {
    spec.validate()?;
    for path_str in spec.required_render_paths() {
        let path = Path::new(path_str);
        if !path.is_file() {
            return Err(TimelineError::Export(format!(
                "連番PNGの素材ファイルが見つかりません: {path_str}"
            )));
        }
    }
    Ok(())
}

/// Exports `[start_frame, end_frame)` of `sequence` as numbered RGBA8 PNG files into
/// `spec.output_dir` using the exact same [`TimelineFrameRendererPort`] used by Preview PNG.
pub fn export_timeline_png_sequence(
    sequence: &TimelineSequence,
    spec: &PngSequenceExportSpec,
    frame_renderer: &dyn TimelineFrameRendererPort,
) -> Result<PngSequenceExportOutcome, TimelineError> {
    spec.validate()?;

    let expanded = sequence.expanded_for_evaluation();
    let base_seq = expanded.as_ref();

    for seq_spec in base_seq.clip_image_sequences.values() {
        validate_image_sequence_files_exist(seq_spec)?;
    }

    let total_frames = base_seq.total_frames().max(1);
    let start_frame = spec.start_frame.unwrap_or(0);
    let end_frame = spec.end_frame.unwrap_or(total_frames);
    if end_frame <= start_frame {
        return Err(TimelineError::InvalidSpec(format!(
            "書き出しフレーム範囲が空です: {start_frame}..{end_frame}"
        )));
    }

    let out_dir = Path::new(&spec.output_dir);
    fs::create_dir_all(out_dir).map_err(|err| {
        TimelineError::Export(format!(
            "透過PNG連番の出力フォルダ '{}' を作成できませんでした: {err}",
            out_dir.display()
        ))
    })?;

    let mut render_seq = base_seq.clone();
    if let (Some(w), Some(h)) = (spec.width, spec.height) {
        render_seq.width = w;
        render_seq.height = h;
    }

    let bg_hex = if spec.transparent_background {
        "transparent".to_string()
    } else {
        spec.background_hex
            .clone()
            .unwrap_or_else(|| "#141518".to_string())
    };

    let frame_count = end_frame - start_frame;
    let mut exported_paths = Vec::with_capacity(frame_count as usize);
    let mut out_width = render_seq.width;
    let mut out_height = render_seq.height;

    for offset in 0..frame_count {
        let frame_idx = start_frame + offset;
        let frame_spec = render_seq.build_frame_spec_at_frame(frame_idx, None, bg_hex.clone());
        let rendered = frame_renderer.render_frame(&frame_spec)?;
        out_width = rendered.width;
        out_height = rendered.height;

        let file_num = spec.start_number.saturating_add(offset);
        let file_name = format_sequence_filename(&spec.prefix, file_num, spec.pad_width);
        let dest_path = out_dir.join(file_name);
        write_png_frame_atomically(&dest_path, &rendered.bytes)?;
        exported_paths.push(dest_path.to_string_lossy().to_string());
    }

    Ok(PngSequenceExportOutcome {
        output_dir: spec.output_dir.clone(),
        width: out_width,
        height: out_height,
        fps: render_seq.fps.max(1),
        start_number: spec.start_number,
        frame_count,
        exported_paths,
    })
}
