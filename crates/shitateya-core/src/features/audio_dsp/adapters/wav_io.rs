use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::features::audio_dsp::application::flows::{PendingStemArtifact, StemExportIoPort};
use crate::features::audio_dsp::domain::{
    decode_wav_pcm, validate_safe_filename, AudioDspError, StereoPcmBuffer, RIFF_MAX_FILE_BYTES,
};

use super::{reserve_temp_audio_path, TempOutputFileGuard};

const WAV_METADATA_SLACK_BYTES: u64 = 64 * 1024 * 1024;

/// Concrete filesystem adapter implementing WAV decoding, path/symlink/hardlink safety checks,
/// and 2-phase atomic batch commits with rollback on partial failure.
#[derive(Debug, Default, Clone, Copy)]
pub struct FsStemExportPort;

fn is_same_file_identity(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    if let (Ok(ca), Ok(cb)) = (fs::canonicalize(a), fs::canonicalize(b)) {
        if ca == cb {
            return true;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) {
            if ma.dev() == mb.dev() && ma.ino() == mb.ino() {
                return true;
            }
        }
    }
    false
}

/// Rejects `output_dir` itself (or any uncreated tail component's existing parent)
/// if it is a symlink (including broken symlinks) or non-directory.
/// Never mutates the filesystem so validation failures remain side-effect-free.
fn resolve_safe_output_dir_readonly(output_dir: &Path) -> Result<PathBuf, AudioDspError> {
    if output_dir.as_os_str().is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "output_dir must not be empty".to_string(),
        ));
    }

    match fs::symlink_metadata(output_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(AudioDspError::InvalidConfig(
                    "output_dir must not be a symlink".to_string(),
                ));
            }
            if !meta.is_dir() {
                return Err(AudioDspError::InvalidConfig(
                    "output_dir is not a directory".to_string(),
                ));
            }
            fs::canonicalize(output_dir).map_err(|err| {
                AudioDspError::InvalidConfig(format!("failed to canonicalize output_dir: {err}"))
            })
        }
        Err(_) => {
            // Walk up to the nearest existing ancestor without creating anything.
            let mut cursor = output_dir;
            let mut missing_segments = Vec::new();
            loop {
                match fs::symlink_metadata(cursor) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() {
                            return Err(AudioDspError::InvalidConfig(
                                "output_dir parent must not be a symlink".to_string(),
                            ));
                        }
                        if !meta.is_dir() {
                            return Err(AudioDspError::InvalidConfig(
                                "output_dir parent is not a directory".to_string(),
                            ));
                        }
                        let mut resolved = fs::canonicalize(cursor).map_err(|err| {
                            AudioDspError::InvalidConfig(format!(
                                "failed to canonicalize output_dir ancestor: {err}"
                            ))
                        })?;
                        for seg in missing_segments.into_iter().rev() {
                            resolved.push(seg);
                        }
                        return Ok(resolved);
                    }
                    Err(_) => {
                        if let Some(name) = cursor.file_name() {
                            missing_segments.push(name.to_os_string());
                        }
                        match cursor.parent() {
                            Some(parent) if !parent.as_os_str().is_empty() && parent != cursor => {
                                cursor = parent;
                            }
                            _ => {
                                return Err(AudioDspError::InvalidConfig(
                                    "output_dir has no valid existing ancestor directory"
                                        .to_string(),
                                ));
                            }
                        }
                    }
                }
            }
        }
    }
}

fn ensure_path_contained_in_dir(base_canon: &Path, candidate: &Path) -> Result<(), AudioDspError> {
    if let Ok(meta) = fs::symlink_metadata(candidate) {
        if meta.file_type().is_symlink() {
            let resolved = fs::canonicalize(candidate).map_err(|err| {
                AudioDspError::InvalidConfig(format!(
                    "target path is a broken or unresolvable symlink '{}': {err}",
                    candidate.display()
                ))
            })?;
            if !resolved.starts_with(base_canon) {
                return Err(AudioDspError::InvalidConfig(
                    "target symlink escapes designated output directory".to_string(),
                ));
            }
        }
        if meta.is_dir() {
            return Err(AudioDspError::InvalidConfig(format!(
                "target output path '{}' is an existing directory",
                candidate.display()
            )));
        }
    }
    Ok(())
}

impl StemExportIoPort for FsStemExportPort {
    fn read_wav_file(
        &self,
        path: &Path,
        max_buffer_bytes: u64,
    ) -> Result<StereoPcmBuffer, AudioDspError> {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if ext != "wav" {
            return Err(AudioDspError::InvalidConfig(format!(
                "unsupported audio input extension '.{ext}' (Part 2 supports WAV only)"
            )));
        }
        let meta = fs::metadata(path).map_err(|err| {
            AudioDspError::InvalidConfig(format!("cannot read WAV input metadata: {err}"))
        })?;
        if !meta.is_file() {
            return Err(AudioDspError::InvalidConfig(
                "WAV input path is not a regular file".to_string(),
            ));
        }
        let file_len = meta.len();
        if file_len > RIFF_MAX_FILE_BYTES {
            return Err(AudioDspError::InvalidConfig(
                "WAV input file exceeds 4 GiB RIFF size limit".to_string(),
            ));
        }
        // Pre-read bound prevents multi-GiB heap allocation before RIFF header validation.
        let max_file_bytes = max_buffer_bytes
            .saturating_add(WAV_METADATA_SLACK_BYTES)
            .min(RIFF_MAX_FILE_BYTES);
        if file_len > max_file_bytes {
            return Err(AudioDspError::InvalidConfig(format!(
                "WAV input file ({file_len} bytes) exceeds configured buffer budget bound ({max_file_bytes} bytes)"
            )));
        }
        let bytes = fs::read(path).map_err(|err| {
            AudioDspError::ProcessingFailed(format!("failed to read WAV input file: {err}"))
        })?;
        decode_wav_pcm(&bytes, max_buffer_bytes)
    }

    fn validate_output_targets(
        &self,
        output_dir: &Path,
        input_paths: &[PathBuf],
        target_names: &[String],
    ) -> Result<Vec<PathBuf>, AudioDspError> {
        let base_canon = resolve_safe_output_dir_readonly(output_dir)?;

        let mut resolved_targets = Vec::with_capacity(target_names.len());
        for raw_name in target_names {
            let safe_name = validate_safe_filename(raw_name)?;
            let target_path = base_canon.join(&safe_name);
            ensure_path_contained_in_dir(&base_canon, &target_path)?;
            for input in input_paths {
                if is_same_file_identity(input, &target_path) {
                    return Err(AudioDspError::InvalidConfig(format!(
                        "output target '{safe_name}' resolves to the same file as an input WAV"
                    )));
                }
            }
            resolved_targets.push(target_path);
        }
        Ok(resolved_targets)
    }

    fn commit_artifacts(
        &self,
        output_dir: &Path,
        artifacts: &[PendingStemArtifact],
    ) -> Result<Vec<PathBuf>, AudioDspError> {
        // Re-verify output_dir safety immediately before creating directory or writing files.
        let base_canon = resolve_safe_output_dir_readonly(output_dir)?;
        if !base_canon.exists() {
            fs::create_dir_all(&base_canon).map_err(|err| {
                AudioDspError::ProcessingFailed(format!("failed to create output_dir: {err}"))
            })?;
        }
        // Confirm created directory is not a symlink (guards TOCTOU race).
        let post_meta = fs::symlink_metadata(&base_canon).map_err(|err| {
            AudioDspError::InvalidConfig(format!("cannot inspect output_dir: {err}"))
        })?;
        if post_meta.file_type().is_symlink() || !post_meta.is_dir() {
            return Err(AudioDspError::InvalidConfig(
                "output_dir must be a real directory, not a symlink".to_string(),
            ));
        }

        // Phase 1: Stage and sync_all every artifact while holding TempOutputFileGuard for all of them.
        // If any artifact fails in Phase 1, Drop cleans up EVERY staged temp file without touching targets.
        let mut staged: Vec<(PathBuf, TempOutputFileGuard)> = Vec::with_capacity(artifacts.len());
        for artifact in artifacts {
            ensure_path_contained_in_dir(&base_canon, &artifact.target_path)?;
            let guard = reserve_temp_audio_path(&artifact.target_path)?;
            let mut file = OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(&guard.path)
                .map_err(|err| {
                    AudioDspError::ProcessingFailed(format!(
                        "failed to open staged temp file for '{}': {err}",
                        artifact.file_name
                    ))
                })?;
            file.write_all(&artifact.bytes).map_err(|err| {
                AudioDspError::ProcessingFailed(format!(
                    "failed to write staged artifact '{}': {err}",
                    artifact.file_name
                ))
            })?;
            file.sync_all().map_err(|err| {
                AudioDspError::ProcessingFailed(format!(
                    "failed to sync staged artifact '{}': {err}",
                    artifact.file_name
                ))
            })?;
            drop(file);
            staged.push((artifact.target_path.clone(), guard));
        }

        // Phase 2: Back up existing targets and atomically rename staged files; roll back everything on failure.
        let mut backups: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut committed: Vec<PathBuf> = Vec::new();

        let rollback = |committed: &[PathBuf], backups: &[(PathBuf, PathBuf)]| {
            for target in committed {
                let had_backup = backups.iter().any(|(orig, _)| orig == target);
                if !had_backup {
                    let _ = fs::remove_file(target);
                }
            }
            for (orig, bak) in backups.iter().rev() {
                if bak.exists() {
                    let _ = fs::rename(bak, orig);
                }
            }
        };

        for (target, guard) in &mut staged {
            if target.exists() {
                let mut bak_guard = match reserve_temp_audio_path(target) {
                    Ok(g) => g,
                    Err(err) => {
                        rollback(&committed, &backups);
                        return Err(err);
                    }
                };
                if let Err(err) = fs::rename(&*target, &bak_guard.path) {
                    rollback(&committed, &backups);
                    return Err(AudioDspError::ProcessingFailed(format!(
                        "failed to back up existing output file: {err}"
                    )));
                }
                bak_guard.disarm();
                backups.push((target.clone(), bak_guard.path.clone()));
            }
            if let Err(err) = fs::rename(&guard.path, &*target) {
                rollback(&committed, &backups);
                return Err(AudioDspError::ProcessingFailed(format!(
                    "failed to commit output artifact: {err}"
                )));
            }
            guard.disarm();
            committed.push(target.clone());
        }

        // Remove backups only after every target is committed.
        for (_, bak_path) in backups {
            let _ = fs::remove_file(bak_path);
        }

        Ok(committed)
    }
}
