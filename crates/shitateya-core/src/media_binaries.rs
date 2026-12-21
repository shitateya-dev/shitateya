use std::collections::HashSet;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use thiserror::Error;

/// External media processing binary managed by Shitateya adapters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MediaBinary {
    Ffmpeg,
    Ffprobe,
}

impl MediaBinary {
    pub fn binary_name(self) -> &'static str {
        match self {
            Self::Ffmpeg => "ffmpeg",
            Self::Ffprobe => "ffprobe",
        }
    }

    pub fn env_var_name(self) -> &'static str {
        match self {
            Self::Ffmpeg => "SHITATEYA_FFMPEG_BIN",
            Self::Ffprobe => "SHITATEYA_FFPROBE_BIN",
        }
    }
}

/// Origin from which a media binary executable was resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaBinarySource {
    EnvOverride,
    Bundled,
    SystemPath,
}

/// Resolved executable path and discovery source for `ffmpeg` / `ffprobe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedMediaBinary {
    pub path: PathBuf,
    pub source: MediaBinarySource,
}

/// Actionable Japanese error returned when a required media binary cannot be resolved.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum MediaBinaryError {
    #[error(
        "環境変数 {env_var} に指定されたパス '{}' に実行可能な {tool} が見つかりませんでした。設定を見直すか、環境変数を解除してください。",
        path.display()
    )]
    InvalidOverride {
        tool: &'static str,
        env_var: &'static str,
        path: PathBuf,
    },
    #[error(
        "動画・音声処理エンジン（{tool}）が見つかりませんでした。Shitateya に同梱されたバイナリ・環境変数 {env_var}・システムの PATH を確認しましたが利用できませんでした。Shitateya を再インストールするか、{tool} を導入してください。"
    )]
    NotFound {
        tool: &'static str,
        env_var: &'static str,
        searched_paths: Vec<PathBuf>,
    },
}

/// Resolves `ffmpeg` or `ffprobe` in priority order:
/// 1. Explicit environment variable (`SHITATEYA_FFMPEG_BIN` / `SHITATEYA_FFPROBE_BIN`)
/// 2. Bundled binary next to `current_exe()` (macOS `.app/Contents/MacOS/`, Tauri sidecar
///    target-triple names, `Resources/bin/`, and `/usr/lib/shitateya/bin/`)
/// 3. System `PATH`
pub fn resolve_media_binary(binary: MediaBinary) -> Result<ResolvedMediaBinary, MediaBinaryError> {
    let env_override = env::var_os(binary.env_var_name());
    let current_exe = env::current_exe().ok();
    let path_var = env::var_os("PATH");
    resolve_media_binary_with_context(
        binary,
        env_override.as_deref(),
        current_exe.as_deref(),
        path_var.as_deref(),
        true,
    )
}

/// Context-injectable resolver used both by `resolve_media_binary` and by tests
/// verifying bundled/sidecar/PATH resolution priority deterministically.
pub fn resolve_media_binary_with_context(
    binary: MediaBinary,
    env_override: Option<&OsStr>,
    current_exe: Option<&Path>,
    path_var: Option<&OsStr>,
    include_system_bundle_dirs: bool,
) -> Result<ResolvedMediaBinary, MediaBinaryError> {
    let tool = binary.binary_name();
    let env_var = binary.env_var_name();

    // 1. Explicit environment override
    if let Some(raw) = env_override {
        if !raw.to_string_lossy().trim().is_empty() {
            let candidate = PathBuf::from(raw);
            if is_executable_file(&candidate) {
                return Ok(ResolvedMediaBinary {
                    path: candidate,
                    source: MediaBinarySource::EnvOverride,
                });
            }
            return Err(MediaBinaryError::InvalidOverride {
                tool,
                env_var,
                path: candidate,
            });
        }
    }

    let mut searched_paths = Vec::new();
    let mut seen = HashSet::new();

    // 2. Bundled binaries relative to the running executable and system bundle dirs
    for candidate in bundled_candidate_paths(binary, current_exe, include_system_bundle_dirs) {
        if !seen.insert(candidate.clone()) {
            continue;
        }
        if is_executable_file(&candidate) {
            return Ok(ResolvedMediaBinary {
                path: candidate,
                source: MediaBinarySource::Bundled,
            });
        }
        searched_paths.push(candidate);
    }

    // 3. System PATH fallback
    if let Some(raw_path) = path_var {
        if !raw_path.is_empty() {
            let exe_name = platform_executable_name(tool);
            for dir in env::split_paths(raw_path) {
                if dir.as_os_str().is_empty() {
                    continue;
                }
                let candidate = dir.join(&exe_name);
                if !seen.insert(candidate.clone()) {
                    continue;
                }
                if is_executable_file(&candidate) {
                    return Ok(ResolvedMediaBinary {
                        path: candidate,
                        source: MediaBinarySource::SystemPath,
                    });
                }
                searched_paths.push(candidate);
            }
        }
    }

    Err(MediaBinaryError::NotFound {
        tool,
        env_var,
        searched_paths,
    })
}

/// Builds a `std::process::Command` targeting the resolved `ffmpeg` or `ffprobe` binary.
pub fn media_command(binary: MediaBinary) -> Result<Command, MediaBinaryError> {
    let resolved = resolve_media_binary(binary)?;
    Ok(Command::new(resolved.path))
}

/// Returns `true` when the resolved binary exists and successfully executes `-version`.
pub fn is_media_binary_available(binary: MediaBinary) -> bool {
    let Ok(mut cmd) = media_command(binary) else {
        return false;
    };
    cmd.arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn bundled_candidate_paths(
    binary: MediaBinary,
    current_exe: Option<&Path>,
    include_system_bundle_dirs: bool,
) -> Vec<PathBuf> {
    let names = candidate_binary_filenames(binary.binary_name());
    let mut dirs = Vec::new();

    if let Some(exe) = current_exe {
        push_exe_relative_dirs(exe, &mut dirs);
        if let Ok(canonical) = fs::canonicalize(exe) {
            if canonical != exe {
                push_exe_relative_dirs(&canonical, &mut dirs);
            }
        }
    }

    if include_system_bundle_dirs {
        #[cfg(unix)]
        {
            dirs.push(PathBuf::from("/usr/lib/shitateya/bin"));
            dirs.push(PathBuf::from("/usr/local/lib/shitateya/bin"));
        }
    }

    let mut out = Vec::new();
    for dir in dirs {
        for name in &names {
            out.push(dir.join(name));
        }
    }
    out
}

fn push_exe_relative_dirs(exe_path: &Path, dirs: &mut Vec<PathBuf>) {
    let Some(exe_dir) = exe_path.parent() else {
        return;
    };
    if exe_dir.as_os_str().is_empty() {
        return;
    }

    // Sibling of the executable (e.g., Shitateya.app/Contents/MacOS/ffmpeg)
    dirs.push(exe_dir.to_path_buf());
    dirs.push(exe_dir.join("bin"));
    dirs.push(exe_dir.join("binaries"));

    // Sibling bundle resource/lib layouts (e.g., Contents/Resources/bin, /usr/lib/shitateya/bin)
    if let Some(parent) = exe_dir.parent() {
        if !parent.as_os_str().is_empty() {
            dirs.push(parent.join("Resources").join("bin"));
            dirs.push(parent.join("Resources"));
            dirs.push(parent.join("lib").join("shitateya").join("bin"));
            dirs.push(parent.join("lib").join("shitateya"));
        }
    }
}

fn candidate_binary_filenames(tool: &str) -> Vec<OsString> {
    let mut names = vec![platform_executable_name(tool)];
    for triple in target_triple_suffixes() {
        let sidecar = format!("{tool}-{triple}");
        names.push(platform_executable_name(&sidecar));
    }
    names
}

fn platform_executable_name(stem: &str) -> OsString {
    if cfg!(windows) {
        OsString::from(format!("{stem}.exe"))
    } else {
        OsString::from(stem)
    }
}

fn target_triple_suffixes() -> &'static [&'static str] {
    match (env::consts::OS, env::consts::ARCH) {
        ("macos", "aarch64") => &["aarch64-apple-darwin", "universal-apple-darwin"],
        ("macos", "x86_64") => &["x86_64-apple-darwin", "universal-apple-darwin"],
        ("linux", "x86_64") => &["x86_64-unknown-linux-gnu", "x86_64-unknown-linux-musl"],
        ("linux", "aarch64") => &["aarch64-unknown-linux-gnu", "aarch64-unknown-linux-musl"],
        ("windows", "x86_64") => &["x86_64-pc-windows-msvc"],
        ("windows", "aarch64") => &["aarch64-pc-windows-msvc"],
        _ => &[],
    }
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}
