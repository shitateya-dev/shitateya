pub mod commands;
pub mod contracts;
pub mod headless;

use tauri::http::{header::CONTENT_TYPE, Response, StatusCode};
use tauri::Manager;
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

    tauri::Builder::default()
        .manage(AppState::default())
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
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Shitateya Tauri application");
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use shitateya_core::app::ShitateyaApp;
    use specta_typescript::Typescript;

    use super::{build_specta_builder, headless};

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
    fn headless_version_cli_and_mcp_walking_skeleton() {
        assert!(headless::version_line().starts_with("shitateya "));
        assert_eq!(headless::run_cli(&["info".to_string()]), 0);
        assert_eq!(headless::run_cli(&["unknown-subcmd".to_string()]), 2);

        let app = ShitateyaApp::new();
        let init_resp = headless::handle_mcp_json_line(
            &app,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#,
        );
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "shitateya");

        let tools_resp = headless::handle_mcp_json_line(
            &app,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        );
        assert!(tools_resp["result"]["tools"]
            .as_array()
            .is_some_and(|list| !list.is_empty()));
    }
}
