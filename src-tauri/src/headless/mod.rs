//! Headless entrypoints invoked from `main.rs` before Tauri/WebView initialization,
//! plus shared `.sht` project-bundle persistence used by MCP, CLI, and GUI live sync.
//!
//! MCP tool handlers are vertically sliced by studio/domain (`project`, `photo`,
//! `timeline`, `audio`, `subtitles`, `presets`) so concurrent changes in separate
//! studios stay isolated within their own submodule.

mod alpha_matting;
mod args;
mod audio;
mod bible;
mod cli;
mod color_cel_karaoke;
mod color_transfer_lut;
mod compositing;
mod interchange;
mod keyer_tracking;
mod library;
mod mograph;
mod photo;
mod presets;
mod project;
mod scene3d;
mod scene_presets;
mod studio_parity;
mod subtitles;
mod timeline;
mod transactions;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde_json::Value;
use shitateya_core::app::{CoreError, ShitateyaApp};
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, AgentBridgeError, FileFingerprint, McpToolExposureConfig,
};
use shitateya_core::features::audio_dsp::domain::AudioDspError;
use shitateya_core::features::project::application::flows::ProjectSnapshot;
use shitateya_core::features::project::domain::hub::{
    is_bare_project_filename, join_dir_and_filename,
};
use shitateya_core::features::project::domain::{normalize_project_save_path, ProjectError};
use shitateya_core::features::timeline::domain::{TimelineError, TimelineSequence};

pub use cli::run_cli;

pub fn version_line() -> String {
    format!("shitateya {}", env!("CARGO_PKG_VERSION"))
}

pub fn usage_text() -> &'static str {
    "Shitateya — Non-destructive photo, composite & timeline video studio\n\
\n\
Usage:\n\
  shitateya [project.sht]                          Launch desktop GUI (optionally opening a .sht file)\n\
  shitateya --version | -V                         Print version and exit\n\
  shitateya --help | -h                            Show this help message\n\
  shitateya cli <subcommand> [args...]             Run headless CLI against shitateya-core\n\
  shitateya export-audio-stems --project <p.sht> --output-dir <dir> [options]  Export separated WAV stems & QC check sheets\n\
  shitateya restore-voice --input <in.wav> --output <out.wav> [options]  Restore voice WAV (denoise, hum, de-plosive, de-esser)\n\
  shitateya pitch-time-stretch --input <in.wav> --output <out.wav> [options]  Pitch-independent time stretch & pitch shift\n\
  shitateya content-aware-fill --input <in.png> --output <out.png> [options]  Remove unwanted objects with exemplar fill\n\
  shitateya photo-restore --input <in.img> --output <out.img> [options]  Restore photo (NLM denoise, dehaze, clarity, sharpen)\n\
  shitateya alpha-matting --input <in.img> --trimap <t.img> --output <out.png> [options]  Color-guided alpha matting & decontamination\n\
  shitateya color-transfer --source <in.img> (--reference <ref.img> | --apply-cube <in.cube>) --output <out.img> [options]  CIELAB color match transfer & .cube 3D LUT\n\
  shitateya mcp [options]                          Run headless stdio MCP server (JSON-RPC 2.0, default: compact 10 tools)\n\
\n\
MCP options:\n\
  --tool-exposure <compact|full>                   Expose 10 resident tools (default) or all 153 tools\n\
  --toolset <csv>                                  Expose 3 discovery meta-tools + selected domain toolset(s)\n\
                                                   (core, video, project, photo, timeline, color, audio, subtitles,\n\
                                                    mograph, scene3d, keying_tracking, presets, library, timesheet,\n\
                                                    bible, transactions)\n\
  Env fallback: SHITATEYA_MCP_TOOL_EXPOSURE=compact|full (CLI flag takes precedence)\n\
\n\
CLI subcommands:\n\
  shitateya cli info                               Print engine capabilities as JSON\n\
  shitateya cli tools                              List available MCP tool descriptors as JSON\n\
  shitateya cli list-ops [--category <c>] [--query <q>] [--json]  Search/list all 150 operations (0 MCP tokens)\n\
  shitateya cli describe-op <name> [--json]        Show inputSchema & accepted keys for one operation\n\
  shitateya cli create [name_or_file] [options]    Create a .sht project in the default projects folder
  shitateya cli init <project.sht> [options]       Create a non-destructive .sht project file at a path\n\
  shitateya cli inspect <project.sht>              Inspect canvas, media pool, layers, and timeline\n\
  shitateya cli apply <project.sht> <op> [json]    Execute an edit operation and persist .sht\n\
  shitateya cli render-frame <project.sht> <ms> <out.png>  Render timeline preview frame PNG\n\
  shitateya cli export-image <project.sht> <out>   Export rendered still image (png/jpeg/webp/avif)\n\
  shitateya cli compare-export-candidates <project.sht> [options]  Compare export candidates\n\
  shitateya cli export-psd <project.sht> <out.psd> Export Photoshop multi-layer .psd document\n\
  shitateya cli export-video <project.sht> <out>   Export timeline video via FFmpeg (mp4)\n\
  shitateya cli export-audio-stems --project <p.sht> --output-dir <dir> [options]\n\
  shitateya cli restore-voice --input <in.wav> --output <out.wav> [options]\n\
  shitateya cli pitch-time-stretch --input <in.wav> --output <out.wav> [options]\n\
  shitateya cli content-aware-fill --input <in.png> --output <out.png> [options]\n\
  shitateya cli photo-restore --input <in.img> --output <out.img> [options]\n\
  shitateya cli alpha-matting --input <in.img> --trimap <t.img> --output <out.png> [options]\n\
  shitateya cli color-transfer --source <in.img> (--reference <ref.img> | --apply-cube <in.cube>) --output <out.img> [options]\n\
  shitateya cli bundle-projects --output <dir> --projects <a.sht> [...] [--exclude-non-redistributable <p> ...]\n\
  shitateya cli extract-bundle-project --project <bundled.sht> --output <dir>\n"
}

/// Resolves an existing project path for headless CLI and MCP operations.
///
/// - Existing paths (relative to CWD or absolute) are returned unchanged.
/// - Bare filenames/stems (without any directory separator) check `<name>.sht`
///   in CWD first, then `<default_projects_dir>/<name>` and
///   `<default_projects_dir>/<name>.sht`.
/// - Falls back to `raw_path` unchanged so downstream errors preserve user input.
pub(super) fn resolve_headless_project_path(app: &ShitateyaApp, raw_path: &str) -> String {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || Path::new(trimmed).is_file() || !is_bare_project_filename(trimmed) {
        return raw_path.to_string();
    }
    let normalized = normalize_project_save_path(trimmed).unwrap_or_else(|_| trimmed.to_string());
    if normalized != trimmed && Path::new(&normalized).is_file() {
        return normalized;
    }
    if let Ok(default_dir) = app.default_projects_dir() {
        let exact_candidate = join_dir_and_filename(&default_dir, trimmed);
        if Path::new(&exact_candidate).is_file() {
            return exact_candidate;
        }
        if normalized != trimmed {
            let normalized_candidate = join_dir_and_filename(&default_dir, &normalized);
            if Path::new(&normalized_candidate).is_file() {
                return normalized_candidate;
            }
        }
    }
    raw_path.to_string()
}

/// Reads the file mtime + size fingerprint used to detect external changes.
pub fn read_file_fingerprint(path: &str) -> Result<Option<FileFingerprint>, String> {
    let metadata = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Failed to stat '{path}': {err}")),
    };
    let modified_unix_nanos = metadata
        .modified()
        .ok()
        .and_then(|ts| ts.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |dur| dur.as_nanos());
    Ok(Some(FileFingerprint {
        modified_unix_nanos,
        size_bytes: metadata.len(),
    }))
}

/// Loads a `.sht` (or legacy `.json`) project bundle including Photo, MediaPool,
/// and Timeline into `app`.
pub fn load_project_bundle(
    app: &ShitateyaApp,
    project_path: &str,
    source: &str,
) -> Result<(ProjectSnapshot, TimelineSequence), String> {
    let snapshot = app
        .open_project_from_path(project_path, source)
        .map_err(|err| err.to_string())?;
    let timeline = app
        .get_timeline(&snapshot.document.id)
        .map_err(|err| err.to_string())?;
    Ok((snapshot, timeline))
}

/// Persists Photo, MediaPool, and Timeline atomically into a single `.sht` file.
pub fn save_project_bundle(
    app: &ShitateyaApp,
    project_id: &str,
    project_path: &str,
) -> Result<(ProjectSnapshot, TimelineSequence), String> {
    let snapshot = app
        .save_project_to_path(project_id, project_path)
        .map_err(|err| err.to_string())?;
    let timeline = app
        .get_timeline(project_id)
        .map_err(|err| err.to_string())?;
    Ok((snapshot, timeline))
}

struct LoadedSession {
    project_id: String,
    fingerprint: Option<FileFingerprint>,
}

/// Session-aware MCP tool executor backed by `ShitateyaApp` and atomic `.sht` files.
pub struct ShitateyaMcpExecutor<'a> {
    app: &'a ShitateyaApp,
    source: String,
    sessions: Mutex<HashMap<String, LoadedSession>>,
}

impl<'a> ShitateyaMcpExecutor<'a> {
    pub fn new(app: &'a ShitateyaApp, source: impl Into<String>) -> Self {
        Self {
            app,
            source: source.into(),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn ensure_loaded(&self, project_path: &str) -> Result<String, AgentBridgeError> {
        let resolved = resolve_headless_project_path(self.app, project_path);
        let resolved_path = resolved.as_str();
        let current_fp =
            read_file_fingerprint(resolved_path).map_err(AgentBridgeError::SyncFailure)?;
        {
            let guard = self.sessions.lock().map_err(|_| {
                AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string())
            })?;
            if let Some(session) = guard.get(resolved_path) {
                if session.fingerprint == current_fp {
                    return Ok(session.project_id.clone());
                }
            }
        }

        let (snapshot, _) = load_project_bundle(self.app, resolved_path, &self.source)
            .map_err(AgentBridgeError::SyncFailure)?;
        let project_id = snapshot.document.id.clone();

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string()))?;
        guard.insert(
            resolved,
            LoadedSession {
                project_id: project_id.clone(),
                fingerprint: current_fp,
            },
        );
        Ok(project_id)
    }

    fn persist_session(
        &self,
        project_path: &str,
        project_id: &str,
    ) -> Result<(ProjectSnapshot, TimelineSequence, String), AgentBridgeError> {
        let resolved = resolve_headless_project_path(self.app, project_path);
        let target_path = resolved.as_str();
        let (snapshot, timeline) = save_project_bundle(self.app, project_id, target_path)
            .map_err(AgentBridgeError::SyncFailure)?;
        let saved_path = snapshot
            .file_path
            .clone()
            .unwrap_or_else(|| target_path.to_string());
        let fp = read_file_fingerprint(&saved_path).map_err(AgentBridgeError::SyncFailure)?;

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string()))?;
        guard.insert(
            saved_path.clone(),
            LoadedSession {
                project_id: project_id.to_string(),
                fingerprint: fp.clone(),
            },
        );
        if saved_path != target_path {
            guard.insert(
                resolved,
                LoadedSession {
                    project_id: project_id.to_string(),
                    fingerprint: fp,
                },
            );
        }
        Ok((snapshot, timeline, saved_path))
    }

    fn map_core_error(&self, project_id: &str, err: CoreError) -> AgentBridgeError {
        match err {
            CoreError::Timeline(TimelineError::TrackNotFound(missing_id)) => {
                let track_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| seq.tracks.into_iter().map(|t| t.id).collect())
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "トラック",
                    &missing_id,
                    &track_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::ClipNotFound(missing_id)) => {
                let clip_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.clips.into_iter().map(|c| c.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "クリップ",
                    &missing_id,
                    &clip_ids,
                    3,
                ))
            }
            CoreError::Project(ProjectError::LayerNotFound(missing_id)) => {
                let layer_ids: Vec<String> = self
                    .app
                    .get_project(project_id)
                    .map(|snap| snap.document.layers.into_iter().map(|l| l.id).collect())
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "レイヤー",
                    &missing_id,
                    &layer_ids,
                    3,
                ))
            }
            CoreError::Project(ProjectError::MediaAssetNotFound(missing_id)) => {
                let asset_ids: Vec<String> = self
                    .app
                    .get_project(project_id)
                    .map(|snap| snap.document.media_pool.into_iter().map(|a| a.id).collect())
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "メディア素材",
                    &missing_id,
                    &asset_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::KeyframeNotFound(missing_id)) => {
                let kf_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.clips.into_iter())
                            .flat_map(|c| c.keyframes.into_iter().map(|k| k.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "キーフレーム",
                    &missing_id,
                    &kf_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::EffectNotFound(missing_id)) => {
                let effect_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.clips.into_iter())
                            .flat_map(|c| c.effects.into_iter().map(|e| e.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "エフェクト",
                    &missing_id,
                    &effect_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::SubtitleCueNotFound(missing_id)) => {
                let cue_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.subtitle_cues.into_iter().map(|c| c.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "字幕キュー",
                    &missing_id,
                    &cue_ids,
                    3,
                ))
            }
            CoreError::AudioDsp(
                AudioDspError::InvalidConfig(msg) | AudioDspError::PresetNotFound(msg),
            ) => AgentBridgeError::InvalidRequest(msg),
            other => AgentBridgeError::SyncFailure(other.to_string()),
        }
    }
}

impl McpToolExecutorPort for ShitateyaMcpExecutor<'_> {
    fn execute_batch_edit(&self, arguments: &Value) -> Option<Result<Value, AgentBridgeError>> {
        Some(self.tool_batch_edit(arguments))
    }

    fn execute_tool(&self, tool_name: &str, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let args = arguments.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Tool arguments must be a JSON object".to_string())
        })?;
        args::validate_known_tool_arguments(tool_name, args)?;

        if let Some(result) = project::try_execute_stateless(self, tool_name, args, arguments) {
            return result;
        }
        if let Some(result) = photo::try_execute_stateless(self, tool_name, args) {
            return result;
        }
        if let Some(result) = alpha_matting::try_execute_stateless(self, tool_name, args) {
            return result;
        }
        if let Some(result) = color_transfer_lut::try_execute_stateless(self, tool_name, args) {
            return result;
        }
        if let Some(result) = audio::try_execute_stateless(self, tool_name, args) {
            return result;
        }
        if let Some(result) = presets::try_execute_stateless(self, tool_name, args) {
            return result;
        }
        if let Some(result) = library::try_execute_stateless(self, tool_name, args) {
            return result;
        }
        if let Some(result) = scene_presets::try_execute_stateless(self, tool_name, args) {
            return result;
        }

        let raw_project_path = args::required_str(args, "project_path")?;
        let resolved_project_path = resolve_headless_project_path(self.app, raw_project_path);
        let project_path = resolved_project_path.as_str();

        if let Some(result) = project::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = photo::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = timeline::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = audio::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = subtitles::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = presets::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = scene3d::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = library::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = scene_presets::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = transactions::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = bible::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = compositing::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = mograph::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = studio_parity::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = keyer_tracking::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = color_cel_karaoke::try_execute(self, tool_name, project_path, args) {
            return result;
        }
        if let Some(result) = interchange::try_execute(self, tool_name, project_path, args) {
            return result;
        }

        Err(AgentBridgeError::InvalidRequest(format!(
            "Unsupported tool: {tool_name}"
        )))
    }
}

/// Stateful MCP JSON-RPC 2.0 session keeping Undo/Redo history across calls.
pub struct McpSession<'a> {
    executor: ShitateyaMcpExecutor<'a>,
    exposure: McpToolExposureConfig,
}

impl<'a> McpSession<'a> {
    /// Creates a session using default `compact` progressive discovery (10 resident tools).
    pub fn new(app: &'a ShitateyaApp) -> Self {
        Self::with_exposure(app, McpToolExposureConfig::compact())
    }

    /// Creates a session with an explicit exposure policy (`compact`, `full`, or `--toolset`).
    pub fn with_exposure(app: &'a ShitateyaApp, exposure: McpToolExposureConfig) -> Self {
        Self {
            executor: ShitateyaMcpExecutor::new(app, "agent:mcp"),
            exposure,
        }
    }

    pub fn handle_line(&self, raw: &str) -> Option<Value> {
        let flow = McpDispatchFlow::with_exposure(
            "shitateya",
            env!("CARGO_PKG_VERSION"),
            &self.executor,
            self.exposure.clone(),
        );
        flow.handle_json_line(raw)
    }
}

pub enum McpCliAction {
    Help,
    Run(McpToolExposureConfig),
}

pub fn mcp_usage_text() -> &'static str {
    "Usage: shitateya mcp [--tool-exposure compact|full] [--toolset <csv>]\n\
\n\
Options:\n\
  --tool-exposure <compact|full>  Default 'compact' (3 meta + 7 core = 10 tools) or 'full' (153 tools)\n\
  --toolset <csv>                 Expose 3 discovery meta-tools + selected toolset(s)\n\
                                  Valid: core, video, project, photo, timeline, color, audio,\n\
                                  subtitles, mograph, scene3d, keying_tracking, presets,\n\
                                  library, timesheet, bible, transactions\n\
  -h, --help                      Show this help message\n\
\n\
Environment:\n\
  SHITATEYA_MCP_TOOL_EXPOSURE     Fallback for --tool-exposure (CLI flag takes precedence)\n"
}

pub fn parse_mcp_args(args: &[String], env_exposure: Option<&str>) -> Result<McpCliAction, String> {
    let mut cli_exposure: Option<&str> = None;
    let mut cli_toolset: Option<&str> = None;

    let mut idx = 0;
    while idx < args.len() {
        let arg = args[idx].as_str();
        match arg {
            "-h" | "--help" => return Ok(McpCliAction::Help),
            "--tool-exposure" => {
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    return Err(
                        "--tool-exposure の値が指定されていません。'compact' または 'full' を指定してください。"
                            .to_string(),
                    );
                };
                cli_exposure = Some(val.as_str());
                idx += 2;
            }
            "--toolset" => {
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    return Err(
                        "--toolset の値が指定されていません。カンマ区切りの分野名を指定してください。"
                            .to_string(),
                    );
                };
                cli_toolset = Some(val.as_str());
                idx += 2;
            }
            other if other.starts_with("--tool-exposure=") => {
                cli_exposure = Some(&other["--tool-exposure=".len()..]);
                idx += 1;
            }
            other if other.starts_with("--toolset=") => {
                cli_toolset = Some(&other["--toolset=".len()..]);
                idx += 1;
            }
            other if other.starts_with('-') => {
                return Err(format!("不明なオプション '{other}' が指定されました。"));
            }
            positional => {
                return Err(format!(
                    "shitateya mcp は位置引数を受け取りません（指定値: '{positional}'）。"
                ));
            }
        }
    }

    let config = McpToolExposureConfig::from_cli_and_env(cli_exposure, cli_toolset, env_exposure)
        .map_err(|err| err.to_string())?;
    Ok(McpCliAction::Run(config))
}

pub fn run_mcp() -> i32 {
    run_mcp_with_args(&[])
}

pub fn run_mcp_with_args(args: &[String]) -> i32 {
    let env_exposure = std::env::var("SHITATEYA_MCP_TOOL_EXPOSURE").ok();
    let config = match parse_mcp_args(args, env_exposure.as_deref()) {
        Ok(McpCliAction::Help) => {
            print!("{}", mcp_usage_text());
            return 0;
        }
        Ok(McpCliAction::Run(cfg)) => cfg,
        Err(msg) => {
            eprintln!("Error: {msg}\n\n{}", mcp_usage_text());
            return 2;
        }
    };

    let app = ShitateyaApp::new();
    let session = McpSession::with_exposure(&app, config);
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let Ok(raw) = line else {
            break;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(response) = session.handle_line(trimmed) {
            if writeln!(stdout, "{response}").is_err() || stdout.flush().is_err() {
                return 1;
            }
        }
    }
    0
}

/// Single-line stateless convenience entry retained for compatibility.
pub fn handle_mcp_json_line(app: &ShitateyaApp, raw: &str) -> Value {
    let session = McpSession::new(app);
    session.handle_line(raw).unwrap_or(Value::Null)
}
