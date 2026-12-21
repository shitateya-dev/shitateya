pub mod commands;
pub mod contracts;
pub mod headless;

use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use shitateya_core::features::agent_bridge::application::flows::ProjectWatchFlow;
use shitateya_core::features::agent_bridge::application::ports::FileMetadataReaderPort;
use shitateya_core::features::agent_bridge::domain::{AgentBridgeError, FileFingerprint};
use tauri::http::{header::CONTENT_TYPE, Response, StatusCode};
use tauri::ipc::InvokeBody;
use tauri::{AppHandle, Emitter, Manager};
use tauri_specta::{collect_commands, Builder};

use crate::commands::agent_bridge::{
    get_agent_bridge_status, get_app_info, list_mcp_tools, list_recent_sync_events,
};
use crate::commands::photo::{
    add_layer, apply_crop, apply_master_adjustment, create_project, export_image, get_preview_meta,
    get_project, import_psd, open_project, redo_project, reorder_layers, save_project,
    set_workspace, undo_project, update_layer, MEDIA_PROTOCOL_SCHEME,
};
use crate::commands::timeline::{
    add_timeline_clip, add_timeline_track, export_video, get_timeline, set_audio_mix_preset,
    set_clip_transition, update_clip_adjustment, update_clip_transform, upsert_ducking_rule,
    upsert_lyrics_cue,
};
use crate::commands::AppState;
use crate::contracts::AgentSyncEventDto;

pub const PROJECT_UPDATED_EVENT: &str = "shitateya://project-updated";
const WATCH_POLL_INTERVAL: Duration = Duration::from_millis(300);
const SELF_SAVE_GRACE_WINDOW: Duration = Duration::from_millis(600);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUpdatedEventPayload {
    pub project_id: String,
    pub revision: u32,
    pub timeline_revision: u32,
    pub source: String,
    pub summary: String,
    pub occurred_at: String,
    pub project_path: String,
}

#[derive(Default)]
struct WatchedProjectSlot {
    path: Option<String>,
    last_fingerprint: Option<FileFingerprint>,
    ignore_until: Option<Instant>,
}

#[derive(Clone, Default)]
pub struct ProjectFileWatcher {
    slot: Arc<Mutex<WatchedProjectSlot>>,
}

impl ProjectFileWatcher {
    pub fn watch_opened_path(&self, path: String) {
        let fp = headless::read_file_fingerprint(&path).ok().flatten();
        if let Ok(mut guard) = self.slot.lock() {
            guard.path = Some(path);
            guard.last_fingerprint = fp;
            guard.ignore_until = None;
        }
    }

    pub fn record_local_save(&self, path: String) {
        let fp = headless::read_file_fingerprint(&path).ok().flatten();
        if let Ok(mut guard) = self.slot.lock() {
            guard.path = Some(path);
            guard.last_fingerprint = fp;
            guard.ignore_until = Some(Instant::now() + SELF_SAVE_GRACE_WINDOW);
        }
    }

    /// Performs a single poll step: detects external file updates, reloads both
    /// `ProjectDocument` and embedded `TimelineSequence` into `state.core`, and
    /// returns the event payload to emit when a change occurred.
    pub fn poll_once(&self, state: &AppState) -> Option<ProjectUpdatedEventPayload> {
        let (path, last_fp, in_grace_window) = {
            let guard = self.slot.lock().ok()?;
            let path = guard.path.clone()?;
            let in_grace = guard
                .ignore_until
                .is_some_and(|deadline| Instant::now() < deadline);
            (path, guard.last_fingerprint.clone(), in_grace)
        };

        let reader = HostFsMetadataReader;
        let flow = ProjectWatchFlow::new(&reader);
        let changed_fp = flow
            .detect_external_change(&path, last_fp.as_ref())
            .ok()
            .flatten()?;

        if in_grace_window {
            if let Ok(mut guard) = self.slot.lock() {
                if guard.path.as_deref() == Some(path.as_str()) {
                    guard.last_fingerprint = Some(changed_fp);
                }
            }
            return None;
        }

        let (snapshot, timeline) =
            headless::load_project_bundle(&state.core, &path, "agent:live_sync").ok()?;

        if let Ok(mut guard) = self.slot.lock() {
            if guard.path.as_deref() == Some(path.as_str()) {
                guard.last_fingerprint = Some(changed_fp);
            }
        }

        let occurred_at = state
            .core
            .recent_sync_events()
            .ok()
            .and_then(|events| events.last().map(|ev| ev.occurred_at.clone()))
            .unwrap_or_else(|| snapshot.document.updated_at.clone());

        Some(ProjectUpdatedEventPayload {
            project_id: snapshot.document.id,
            revision: snapshot.document.revision.max(timeline.revision),
            timeline_revision: timeline.revision,
            source: "agent:live_sync".to_string(),
            summary: "External project file updated".to_string(),
            occurred_at,
            project_path: path,
        })
    }

    fn spawn_background_loop(&self, app_handle: AppHandle) {
        let watcher = self.clone();
        let _ = thread::Builder::new()
            .name("shitateya-project-watcher".to_string())
            .spawn(move || loop {
                thread::sleep(WATCH_POLL_INTERVAL);
                let state = app_handle.state::<AppState>();
                if let Some(payload) = watcher.poll_once(&state) {
                    let _ = app_handle.emit(PROJECT_UPDATED_EVENT, payload);
                }
            });
    }
}

struct HostFsMetadataReader;

impl FileMetadataReaderPort for HostFsMetadataReader {
    fn read_fingerprint(&self, path: &str) -> Result<Option<FileFingerprint>, AgentBridgeError> {
        headless::read_file_fingerprint(path).map_err(AgentBridgeError::SyncFailure)
    }
}

fn extract_input_path(body: &InvokeBody) -> Option<String> {
    let InvokeBody::Json(Value::Object(root)) = body else {
        return None;
    };
    root.get("input")
        .and_then(Value::as_object)
        .and_then(|input| input.get("path"))
        .and_then(Value::as_str)
        .filter(|path| !path.trim().is_empty())
        .map(str::to_string)
}

pub fn build_specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .typ::<AgentSyncEventDto>()
        .commands(collect_commands![
            get_app_info,
            get_agent_bridge_status,
            list_recent_sync_events,
            list_mcp_tools,
            create_project,
            get_project,
            open_project,
            save_project,
            set_workspace,
            add_layer,
            import_psd,
            update_layer,
            reorder_layers,
            apply_master_adjustment,
            apply_crop,
            undo_project,
            redo_project,
            get_preview_meta,
            export_image,
            get_timeline,
            add_timeline_track,
            add_timeline_clip,
            update_clip_transform,
            update_clip_adjustment,
            set_clip_transition,
            upsert_ducking_rule,
            set_audio_mix_preset,
            upsert_lyrics_cue,
            export_video,
        ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = build_specta_builder();
    let specta_handler = builder.invoke_handler();
    let watcher = ProjectFileWatcher::default();
    if let Ok(initial_path) = std::env::var("SHITATEYA_WATCH_PROJECT") {
        if !initial_path.trim().is_empty() {
            watcher.watch_opened_path(initial_path);
        }
    }

    let invoke_watcher = watcher.clone();
    let setup_watcher = watcher.clone();

    tauri::Builder::default()
        .manage(AppState::default())
        .manage(watcher)
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol(MEDIA_PROTOCOL_SCHEME, |ctx, request| {
            let path = request.uri().path();
            let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
            if segments.len() >= 2 && segments[0] == "preview" {
                let state = ctx.app_handle().state::<AppState>();
                if let Ok(rendered) = state.core.render_project_preview(segments[1]) {
                    return Response::builder()
                        .status(StatusCode::OK)
                        .header(CONTENT_TYPE, rendered.mime_type)
                        .body(rendered.bytes)
                        .unwrap_or_else(|_| Response::new(Vec::new()));
                }
            }
            Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(b"preview not found".to_vec())
                .unwrap_or_else(|_| Response::new(Vec::new()))
        })
        .invoke_handler(move |invoke| {
            let command = invoke.message.command().to_string();
            let target_path = extract_input_path(invoke.message.payload());
            if command == "save_project" {
                if let Some(ref path) = target_path {
                    invoke_watcher.record_local_save(path.clone());
                }
            }
            let handled = specta_handler(invoke);
            if command == "open_project" {
                if let Some(path) = target_path {
                    invoke_watcher.watch_opened_path(path);
                }
            }
            handled
        })
        .setup(move |app| {
            builder.mount_events(app);
            setup_watcher.spawn_background_loop(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Shitateya Tauri application");
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::thread;
    use std::time::Duration;

    use serde_json::json;
    use shitateya_core::app::ShitateyaApp;
    use specta_typescript::Typescript;

    use crate::commands::AppState;

    use super::{build_specta_builder, headless, ProjectFileWatcher};

    #[test]
    fn export_bindings() {
        let out_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/generated/bindings.ts");
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent).expect("failed to create src/generated directory");
        }
        build_specta_builder()
            .export(Typescript::default(), &out_path)
            .expect("failed to export TypeScript bindings");
    }

    #[test]
    fn headless_version_cli_and_mcp_full_session() {
        assert!(headless::version_line().starts_with("shitateya "));
        assert_eq!(headless::run_cli(&["info".to_string()]), 0);
        assert_eq!(headless::run_cli(&["unknown-subcmd".to_string()]), 2);

        let app = ShitateyaApp::new();
        let session = headless::McpSession::new(&app);

        let init_resp = session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#)
            .expect("initialize returns response");
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "shitateya");

        // Notification must not produce a JSON-RPC response
        assert!(session
            .handle_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
            .is_none());

        let tools_resp = session
            .handle_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
            .expect("tools/list returns response");
        let tools = tools_resp["result"]["tools"]
            .as_array()
            .expect("tools array");
        assert_eq!(tools.len(), 19);

        let project_path = std::env::temp_dir().join(format!(
            "shitateya_mcp_full_session_{}.json",
            std::process::id()
        ));
        let path_str = project_path.to_string_lossy().to_string();

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("tools/call responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        let created = call(
            3,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "MCP Live Studio",
                "width": 1080,
                "height": 1920,
                "fps": 30
            }),
        );
        assert_eq!(created["project"]["name"], "MCP Live Studio");

        let added = call(
            4,
            "add_layer",
            json!({
                "project_path": path_str,
                "name": "Hero Photo",
                "kind": "image",
                "source_path": "/tmp/hero.png"
            }),
        );
        let layer_id = added["added_layer_id"].as_str().expect("layer id");

        call(
            5,
            "update_layer",
            json!({
                "project_path": path_str,
                "layer_id": layer_id,
                "opacity": 0.85,
                "blend_mode": "overlay"
            }),
        );
        call(
            6,
            "apply_adjustment",
            json!({
                "project_path": path_str,
                "exposure": 0.5,
                "shadows": 0.3
            }),
        );
        call(
            7,
            "apply_crop",
            json!({
                "project_path": path_str,
                "x": 40,
                "y": 80,
                "width": 1000,
                "height": 1760
            }),
        );
        let undone = call(8, "undo_project", json!({ "project_path": path_str }));
        assert!(undone["project"]["crop"].is_null());
        let redone = call(9, "redo_project", json!({ "project_path": path_str }));
        assert_eq!(redone["project"]["crop"]["width"], 1000);

        call(
            10,
            "add_timeline_track",
            json!({
                "project_path": path_str,
                "id": "v3",
                "name": "Photo Collage",
                "kind": "video"
            }),
        );
        call(
            11,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "id": "clip_collage_1",
                "name": "Memory Snapshot",
                "source_path": "/tmp/virtual_snapshot.png",
                "start_ms": 0,
                "duration_ms": 4000
            }),
        );
        call(
            12,
            "update_clip_transform",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "clip_id": "clip_collage_1",
                "zoom": 0.6,
                "pan_x": 0.15,
                "opacity": 0.9
            }),
        );
        call(
            13,
            "update_clip_adjustment",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "clip_id": "clip_collage_1",
                "exposure": 0.4,
                "temperature": 0.2
            }),
        );
        call(
            14,
            "set_clip_transition",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "clip_id": "clip_collage_1",
                "kind": "cross_dissolve",
                "duration_ms": 400
            }),
        );
        call(
            15,
            "upsert_ducking_rule",
            json!({
                "project_path": path_str,
                "id": "duck_1",
                "trigger_track_id": "a_ambient",
                "target_track_id": "a_bgm",
                "attenuation_db": -10.0
            }),
        );
        call(
            16,
            "upsert_lyrics_cue",
            json!({
                "project_path": path_str,
                "track_id": "lyrics_1",
                "id": "cue_1",
                "start_ms": 500,
                "end_ms": 3500,
                "text": "Golden hour memories"
            }),
        );
        let preset_switched = call(
            17,
            "set_audio_mix_preset",
            json!({
                "project_path": path_str,
                "preset": "music_only"
            }),
        );
        assert_eq!(
            preset_switched["timeline"]["active_mix_preset"],
            "music_only"
        );

        let inspected = call(18, "inspect_project", json!({ "project_path": path_str }));
        assert_eq!(
            inspected["project"]["layers"].as_array().map(Vec::len),
            Some(1)
        );
        assert_eq!(
            inspected["timeline"]["ducking_rules"]
                .as_array()
                .map(Vec::len),
            Some(1)
        );

        // CLI inspect & apply against the same JSON file
        assert_eq!(
            headless::run_cli(&["inspect".to_string(), path_str.clone()]),
            0
        );
        assert_eq!(
            headless::run_cli(&[
                "apply".to_string(),
                path_str.clone(),
                "set_audio_mix_preset".to_string(),
                r#"{"preset":"full_mix"}"#.to_string(),
            ]),
            0
        );

        // Verify live sync file watcher detects external edits and reloads state
        let gui_state = AppState::default();
        let watcher = ProjectFileWatcher::default();
        headless::load_project_bundle(&gui_state.core, &path_str, "gui")
            .expect("GUI loads initial bundle");
        watcher.watch_opened_path(path_str.clone());
        assert!(watcher.poll_once(&gui_state).is_none());

        // Simulate external CLI edit (sleep slightly so mtime ticks on coarse FS)
        thread::sleep(Duration::from_millis(20));
        assert_eq!(
            headless::run_cli(&[
                "apply".to_string(),
                path_str.clone(),
                "add_layer".to_string(),
                r#"{"name":"AI Accent","kind":"solid_fill"}"#.to_string(),
            ]),
            0
        );

        let sync_event = watcher
            .poll_once(&gui_state)
            .expect("watcher should detect external CLI modification");
        assert_eq!(sync_event.source, "agent:live_sync");
        assert_eq!(sync_event.project_path, path_str);

        let reloaded = gui_state
            .core
            .get_project(&sync_event.project_id)
            .expect("reloaded project available in GUI AppState");
        assert_eq!(reloaded.document.layers.len(), 2);

        let _ = std::fs::remove_file(&project_path);
    }
}
