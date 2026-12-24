pub mod commands;
pub mod contracts;
pub mod headless;
pub mod media_http_server;
pub mod native_audio;
pub mod observability;

use std::io::{Read, Seek, SeekFrom};
use std::panic::{self, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use shitateya_core::features::agent_bridge::application::flows::ProjectWatchFlow;
use shitateya_core::features::agent_bridge::application::ports::FileMetadataReaderPort;
use shitateya_core::features::agent_bridge::domain::{AgentBridgeError, FileFingerprint};
use shitateya_core::features::timeline::domain::{
    encode_audio_chunk_binary, AudioMixPreset, DEFAULT_PREVIEW_CHUNK_FRAMES,
    MAX_PREVIEW_CHUNK_FRAMES,
};
use tauri::http::{
    header::{
        ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE,
        CONTENT_TYPE, RANGE,
    },
    Method, Response, StatusCode,
};
use tauri::ipc::InvokeBody;
use tauri::{AppHandle, Emitter, Manager, WebviewWindowBuilder};
use tauri_specta::{collect_commands, Builder};

use crate::commands::agent_bridge::{
    get_agent_bridge_status, get_app_info, get_launch_project_path, list_mcp_tools,
    list_recent_sync_events, record_client_telemetry_event,
};
use crate::commands::alpha_matting::photo_alpha_matting;
use crate::commands::asset_library::{
    delete_asset_library_entry, get_asset_library_entry, import_library_asset_to_project,
    list_asset_library_entries, save_asset_to_library, update_asset_library_entry,
};
use crate::commands::audio_dsp::{
    audio_pitch_time_stretch, evaluate_audio_dsp_curve, export_audio_stems, list_audio_dsp_presets,
    measure_audio_dsp_spectrum, process_audio_dsp_file, restore_voice_audio,
};
use crate::commands::audio_playback::{
    get_native_audio_status, native_audio_pause, native_audio_seek,
    native_audio_seek_library_preview, native_audio_start_library_preview,
    native_audio_start_timeline, native_audio_stop, native_audio_update_params,
};
use crate::commands::color_transfer_lut::shitateya_color_transfer_lut;
use crate::commands::photo::{
    add_layer, add_layer_effect, add_media_assets, add_shape_layer, add_text_layer,
    append_layer_brush_stroke, apply_crop, apply_master_adjustment, bundle_projects,
    check_font_resolution, clear_layer_brush_strokes, clear_selection,
    compare_image_export_candidates, content_aware_fill_image, create_project, duplicate_layer,
    export_image, export_psd, extract_bundle_project, get_photo_histogram, get_preview_meta,
    get_project, import_psd, open_project, redo_project, remove_layer, remove_layer_effect,
    remove_media_asset, rename_layer, reorder_layers, sample_photo_pixel, save_project,
    set_color_wheels, set_layer_locked, set_layer_transform, set_selection, set_tone_curve,
    set_workspace, shitateya_restore_photo, undo_project, update_layer, update_project_settings,
    update_shape_layer, update_text_layer, MEDIA_PROTOCOL_SCHEME,
};
use crate::commands::presets::{
    delete_preset, duplicate_preset, export_preset_json, import_preset_json, list_presets,
    save_custom_macro, search_presets, tune_preset,
};
use crate::commands::project_hub::{
    add_registered_project_folder, add_series_episode, assign_project_file_production,
    assign_project_production, create_project_series, get_dialog_dir, get_project_hub,
    record_recent_project, remove_registered_project_folder, rename_project_series,
    rename_series_episode, reorder_series_episodes, resolve_new_project_save_path,
    set_default_projects_dir, set_dialog_dir,
};
use crate::commands::scene3d::{
    export_scene3d_animation_video, inspect_scene3d_mesh_file, render_scene3d_frame_png,
};
use crate::commands::scene_presets::{
    apply_scene_composition_preset, apply_subtitle_default_preset,
    capture_timeline_range_as_scene_preset, delete_scene_composition_preset,
    list_scene_composition_presets, save_scene_composition_preset,
};
use crate::commands::timeline::{
    add_clip_effect, add_timeline_clip, add_timeline_marker, add_timeline_track,
    analyze_clip_motion_track, analyze_clip_stabilization, append_media_clips,
    cancel_preview_cache, create_compound_clip, decompose_compound_clip, delete_custom_lut,
    detect_audio_beats_to_markers, duplicate_compound_clip_independent, export_subtitles_srt,
    export_timeline_interchange, export_timeline_png_sequence, export_timeline_video_variants,
    export_video, get_timeline, import_image_sequence_clip, import_subtitles_srt,
    import_timeline_interchange, inspect_preview_cache, move_timeline_clip,
    place_compound_clip_reference, prepare_preview_cache, remove_adjustment_clip,
    remove_audio_split_edit, remove_clip_effect, remove_clip_keyframe, remove_clip_speed_ramp,
    remove_particle_layer, remove_styled_transition, remove_subtitle_cue, remove_timeline_clip,
    remove_timeline_marker, remove_trim_path, render_timeline_frame,
    replace_clip_image_sequence_frame, set_audio_mix_preset, set_audio_split_edit,
    set_clip_advanced_color, set_clip_anchor, set_clip_audio_mix, set_clip_blend_mode,
    set_clip_depth_plane, set_clip_image_sequence_gap_policy, set_clip_keyer,
    set_clip_motion_tracking, set_clip_parent, set_clip_scene_settings, set_clip_speed_ramp,
    set_clip_track_matte, set_clip_transition, set_compound_instance_metadata,
    set_default_karaoke_subtitle, set_depth_camera, set_styled_transition, set_subtitle_karaoke,
    set_track_audio_mix, set_track_state, set_track_voice_cleanup, snap_to_nearest_marker,
    split_timeline_clip, trim_timeline_clip, unlink_compound_clip_instance, update_clip_adjustment,
    update_clip_keyframe, update_clip_transform, update_compound_nested_clip,
    upsert_adjustment_clip, upsert_clip_keyframe, upsert_compound_nested_subtitle_cue,
    upsert_custom_lut, upsert_ducking_rule, upsert_particle_layer, upsert_subtitle_cue,
    upsert_trim_path,
};
use crate::commands::AppState;
use crate::contracts::{AgentSyncEventDto, ExportProgressEventDto};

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

    /// Performs a single poll step: detects external file updates, reloads
    /// Photo, MediaPool, and Timeline into `state.core`, and returns the event
    /// payload to emit when a change occurred.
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

fn parse_query_u32(query: Option<&str>, key: &str) -> Option<u32> {
    query?.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            v.parse::<u32>().ok()
        } else {
            None
        }
    })
}

fn parse_query_u64(query: Option<&str>, key: &str) -> Option<u64> {
    query?.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            v.parse::<u64>().ok()
        } else {
            None
        }
    })
}

fn parse_query_mix_preset(query: Option<&str>, key: &str) -> Option<AudioMixPreset> {
    query?.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k != key {
            return None;
        }
        match v {
            "full_mix" => Some(AudioMixPreset::FullMix),
            "music_only" => Some(AudioMixPreset::MusicOnly),
            "voice_only" => Some(AudioMixPreset::VoiceOnly),
            _ => None,
        }
    })
}

fn parse_http_byte_range(header_value: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let spec = header_value.trim().strip_prefix("bytes=")?;
    let first_range = spec.split(',').next()?.trim();
    let (start_str, end_str) = first_range.split_once('-')?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() {
        let suffix_len = end_str.parse::<u64>().ok()?;
        if suffix_len == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix_len);
        return Some((start, total_len - 1));
    }

    let start = start_str.parse::<u64>().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_str.is_empty() {
        total_len - 1
    } else {
        end_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn serve_mp4_with_range(
    file_path: &std::path::Path,
    range_header: Option<&str>,
    is_head: bool,
) -> Response<Vec<u8>> {
    serve_file_with_range(file_path, "video/mp4", range_header, is_head)
}

fn serve_file_with_range(
    file_path: &std::path::Path,
    content_type: &str,
    range_header: Option<&str>,
    is_head: bool,
) -> Response<Vec<u8>> {
    const MAX_PROTOCOL_RANGE_BYTES: u64 = 16 * 1024 * 1024;
    let Ok(mut file) = std::fs::File::open(file_path) else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header("X-Content-Type-Options", "nosniff")
            .body(b"media resource not found".to_vec())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    };
    let Ok(meta) = file.metadata() else {
        return Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .header("X-Content-Type-Options", "nosniff")
            .body(b"media metadata error".to_vec())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    };
    let total_len = meta.len();

    if let Some(raw_range) = range_header {
        let Some((start, raw_end)) = parse_http_byte_range(raw_range, total_len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(ACCEPT_RANGES, "bytes")
                .header(CONTENT_RANGE, format!("bytes */{total_len}"))
                .header("X-Content-Type-Options", "nosniff")
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        };
        let end = raw_end.min(start.saturating_add(MAX_PROTOCOL_RANGE_BYTES - 1));
        let chunk_len = end - start + 1;
        let mut buf = Vec::new();
        if !is_head {
            if file.seek(SeekFrom::Start(start)).is_err() {
                return Response::builder()
                    .status(StatusCode::INTERNAL_SERVER_ERROR)
                    .body(Vec::new())
                    .unwrap_or_else(|_| Response::new(Vec::new()));
            }
            buf.reserve(chunk_len as usize);
            if file.take(chunk_len).read_to_end(&mut buf).is_err() {
                return Response::builder()
                    .status(StatusCode::INTERNAL_SERVER_ERROR)
                    .body(Vec::new())
                    .unwrap_or_else(|_| Response::new(Vec::new()));
            }
        }
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(CONTENT_TYPE, content_type)
            .header(ACCEPT_RANGES, "bytes")
            .header(CONTENT_RANGE, format!("bytes {start}-{end}/{total_len}"))
            .header(CONTENT_LENGTH, chunk_len.to_string())
            .header(CACHE_CONTROL, "private, max-age=60")
            .header("X-Content-Type-Options", "nosniff")
            .body(buf)
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let capped_len = total_len.min(MAX_PROTOCOL_RANGE_BYTES);
    let mut body = Vec::new();
    if !is_head {
        body.reserve(capped_len as usize);
        if file.take(capped_len).read_to_end(&mut body).is_err() {
            return Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        }
    }
    let status = if capped_len < total_len {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, content_type)
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_LENGTH, capped_len.to_string())
        .header(CACHE_CONTROL, "private, max-age=60")
        .header("X-Content-Type-Options", "nosniff");
    if capped_len < total_len && capped_len > 0 {
        builder = builder.header(
            CONTENT_RANGE,
            format!("bytes 0-{}/{total_len}", capped_len - 1),
        );
    }
    builder
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn apply_platform_titlebar<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    let builder = builder.theme(Some(tauri::Theme::Dark));
    #[cfg(target_os = "linux")]
    {
        builder.decorations(false)
    }
    #[cfg(target_os = "macos")]
    {
        builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        builder
    }
}

pub fn build_specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .typ::<AgentSyncEventDto>()
        .typ::<ExportProgressEventDto>()
        .commands(collect_commands![
            get_app_info,
            get_launch_project_path,
            get_agent_bridge_status,
            list_recent_sync_events,
            list_mcp_tools,
            record_client_telemetry_event,
            create_project,
            get_project,
            open_project,
            save_project,
            bundle_projects,
            extract_bundle_project,
            get_project_hub,
            set_default_projects_dir,
            add_registered_project_folder,
            remove_registered_project_folder,
            record_recent_project,
            get_dialog_dir,
            set_dialog_dir,
            resolve_new_project_save_path,
            create_project_series,
            rename_project_series,
            add_series_episode,
            rename_series_episode,
            reorder_series_episodes,
            assign_project_production,
            assign_project_file_production,
            set_workspace,
            update_project_settings,
            add_media_assets,
            remove_media_asset,
            add_layer,
            add_text_layer,
            check_font_resolution,
            add_shape_layer,
            update_text_layer,
            update_shape_layer,
            duplicate_layer,
            remove_layer,
            rename_layer,
            set_layer_locked,
            set_layer_transform,
            add_layer_effect,
            remove_layer_effect,
            import_psd,
            update_layer,
            reorder_layers,
            apply_master_adjustment,
            apply_crop,
            set_tone_curve,
            set_color_wheels,
            set_selection,
            clear_selection,
            append_layer_brush_stroke,
            clear_layer_brush_strokes,
            content_aware_fill_image,
            shitateya_restore_photo,
            photo_alpha_matting,
            shitateya_color_transfer_lut,
            sample_photo_pixel,
            undo_project,
            redo_project,
            get_preview_meta,
            get_photo_histogram,
            export_image,
            compare_image_export_candidates,
            export_psd,
            list_presets,
            search_presets,
            tune_preset,
            save_custom_macro,
            duplicate_preset,
            delete_preset,
            export_preset_json,
            import_preset_json,
            get_timeline,
            add_timeline_track,
            set_track_state,
            set_track_audio_mix,
            set_clip_audio_mix,
            add_timeline_clip,
            append_media_clips,
            move_timeline_clip,
            trim_timeline_clip,
            split_timeline_clip,
            remove_timeline_clip,
            create_compound_clip,
            update_compound_nested_clip,
            decompose_compound_clip,
            place_compound_clip_reference,
            duplicate_compound_clip_independent,
            unlink_compound_clip_instance,
            upsert_compound_nested_subtitle_cue,
            set_compound_instance_metadata,
            set_clip_scene_settings,
            update_clip_transform,
            update_clip_adjustment,
            set_clip_transition,
            set_clip_blend_mode,
            set_clip_anchor,
            set_clip_parent,
            set_clip_advanced_color,
            set_clip_keyer,
            set_clip_track_matte,
            set_clip_motion_tracking,
            analyze_clip_stabilization,
            analyze_clip_motion_track,
            upsert_custom_lut,
            delete_custom_lut,
            set_subtitle_karaoke,
            set_default_karaoke_subtitle,
            set_track_voice_cleanup,
            upsert_clip_keyframe,
            update_clip_keyframe,
            remove_clip_keyframe,
            add_clip_effect,
            remove_clip_effect,
            upsert_ducking_rule,
            set_audio_mix_preset,
            upsert_subtitle_cue,
            remove_subtitle_cue,
            import_subtitles_srt,
            export_subtitles_srt,
            export_timeline_interchange,
            import_timeline_interchange,
            render_timeline_frame,
            inspect_preview_cache,
            prepare_preview_cache,
            cancel_preview_cache,
            export_video,
            export_timeline_video_variants,
            upsert_adjustment_clip,
            remove_adjustment_clip,
            upsert_trim_path,
            remove_trim_path,
            upsert_particle_layer,
            remove_particle_layer,
            set_depth_camera,
            set_clip_depth_plane,
            import_image_sequence_clip,
            set_clip_image_sequence_gap_policy,
            replace_clip_image_sequence_frame,
            export_timeline_png_sequence,
            set_audio_split_edit,
            remove_audio_split_edit,
            set_clip_speed_ramp,
            remove_clip_speed_ramp,
            set_styled_transition,
            remove_styled_transition,
            add_timeline_marker,
            remove_timeline_marker,
            snap_to_nearest_marker,
            detect_audio_beats_to_markers,
            list_audio_dsp_presets,
            evaluate_audio_dsp_curve,
            process_audio_dsp_file,
            export_audio_stems,
            restore_voice_audio,
            audio_pitch_time_stretch,
            measure_audio_dsp_spectrum,
            get_native_audio_status,
            native_audio_start_timeline,
            native_audio_update_params,
            native_audio_seek,
            native_audio_pause,
            native_audio_stop,
            native_audio_start_library_preview,
            native_audio_seek_library_preview,
            inspect_scene3d_mesh_file,
            render_scene3d_frame_png,
            export_scene3d_animation_video,
            list_asset_library_entries,
            get_asset_library_entry,
            save_asset_to_library,
            update_asset_library_entry,
            delete_asset_library_entry,
            import_library_asset_to_project,
            list_scene_composition_presets,
            save_scene_composition_preset,
            delete_scene_composition_preset,
            capture_timeline_range_as_scene_preset,
            apply_scene_composition_preset,
            apply_subtitle_default_preset,
        ])
}

fn configure_linux_runtime_env() {
    #[cfg(target_os = "linux")]
    {
        // Prevent WebKitGTK DMA-BUF / GPU compositor crashes and excessive glibc
        // allocator arena growth during heavy image/canvas rendering on Ubuntu.
        const LINUX_ENV_DEFAULTS: &[(&str, &str)] = &[
            ("WEBKIT_DISABLE_DMABUF_RENDERER", "1"),
            ("WEBKIT_DISABLE_COMPOSITING_MODE", "1"),
            ("MALLOC_ARENA_MAX", "2"),
        ];
        for &(key, value) in LINUX_ENV_DEFAULTS {
            if std::env::var_os(key).is_none() {
                std::env::set_var(key, value);
            }
        }
    }
}

const PREVIEW_MAX_EDGE_PX: u32 = 1600;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    run_with_launch_path(None);
}

pub fn run_with_launch_path(launch_project_path: Option<String>) {
    configure_linux_runtime_env();
    observability::init_gui();

    let builder = build_specta_builder();
    let specta_handler = builder.invoke_handler();
    let watcher = ProjectFileWatcher::default();

    if let Some(ref initial_path) = launch_project_path {
        if !initial_path.trim().is_empty() {
            watcher.watch_opened_path(initial_path.clone());
        }
    } else if let Ok(initial_path) = std::env::var("SHITATEYA_WATCH_PROJECT") {
        if !initial_path.trim().is_empty() {
            watcher.watch_opened_path(initial_path);
        }
    }

    let invoke_watcher = watcher.clone();
    let setup_watcher = watcher.clone();

    tauri::Builder::default()
        .manage(AppState::with_desktop_services(launch_project_path))
        .manage(watcher)
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol(
            MEDIA_PROTOCOL_SCHEME,
            |ctx, request, responder| {
                let path = request.uri().path().to_string();
                let query = request.uri().query().map(str::to_string);
                let range_header = request
                    .headers()
                    .get(RANGE)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                let is_head = request.method() == Method::HEAD;
                let core = Arc::clone(&ctx.app_handle().state::<AppState>().core);

                tauri::async_runtime::spawn_blocking(move || {
                    let response = panic::catch_unwind(AssertUnwindSafe(|| {
                        let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();

                        if segments.len() == 3 && segments[0] == "preview-cache" {
                            if let Some(hash) = segments[2].strip_suffix(".mp4") {
                                if let Some(file_path) =
                                    core.resolve_preview_cache_segment_path(segments[1], hash)
                                {
                                    return serve_mp4_with_range(
                                        &file_path,
                                        range_header.as_deref(),
                                        is_head,
                                    );
                                }
                            }
                        } else if segments.len() >= 2 && segments[0] == "preview" {
                            if let Ok(rendered) = core
                                .render_project_preview_bounded(segments[1], PREVIEW_MAX_EDGE_PX)
                            {
                                return Response::builder()
                                    .status(StatusCode::OK)
                                    .header(CONTENT_TYPE, rendered.mime_type)
                                    .header(CACHE_CONTROL, "no-store")
                                    .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                    .body(rendered.bytes)
                                    .unwrap_or_else(|_| Response::new(Vec::new()));
                            }
                        } else if segments.len() >= 2 && segments[0] == "timeline-frame" {
                            let frame_index = parse_query_u64(query.as_deref(), "frameIndex");
                            let time_ms = parse_query_u32(query.as_deref(), "timeMs").unwrap_or(0);
                            let max_width = parse_query_u32(query.as_deref(), "maxWidth")
                                .map(|w| w.clamp(64, 3840))
                                .or(Some(960));
                            let format = crate::media_http_server::parse_frame_format_query(
                                query.as_deref(),
                            );
                            let rendered = match frame_index {
                                Some(idx) => core.render_timeline_frame_at_index_with_format(
                                    segments[1],
                                    idx,
                                    max_width,
                                    format,
                                ),
                                None => core.render_timeline_frame_with_format(
                                    segments[1],
                                    time_ms,
                                    max_width,
                                    format,
                                ),
                            };
                            if let Ok(frame) = rendered {
                                return Response::builder()
                                    .status(StatusCode::OK)
                                    .header(CONTENT_TYPE, frame.mime_type)
                                    .header(CACHE_CONTROL, "no-store")
                                    .header("X-Content-Type-Options", "nosniff")
                                    .body(frame.bytes)
                                    .unwrap_or_else(|_| Response::new(Vec::new()));
                            }
                        } else if segments.len() == 2 && segments[0] == "library-media" {
                            if let Some(decoded_id) =
                                crate::media_http_server::decode_safe_segment(segments[1])
                            {
                                if let Ok((_entry, file_path)) =
                                    core.resolve_asset_library_file_by_id(&decoded_id)
                                {
                                    if let Some(mime) =
                                        crate::media_http_server::content_type_for_media_path(
                                            &file_path,
                                        )
                                    {
                                        return serve_file_with_range(
                                            &file_path,
                                            mime,
                                            range_header.as_deref(),
                                            is_head,
                                        );
                                    }
                                }
                            }
                        } else if segments.len() >= 2 && segments[0] == "timeline-audio" {
                            let start_frame =
                                parse_query_u64(query.as_deref(), "startFrame").unwrap_or(0);
                            let frame_count = parse_query_u32(query.as_deref(), "frames")
                                .map_or(DEFAULT_PREVIEW_CHUNK_FRAMES, |v| v as usize)
                                .clamp(1, MAX_PREVIEW_CHUNK_FRAMES);
                            let mix_preset = parse_query_mix_preset(query.as_deref(), "preset");
                            if let Ok(chunk) = core.render_timeline_audio_chunk(
                                segments[1],
                                start_frame,
                                frame_count,
                                mix_preset,
                            ) {
                                return Response::builder()
                                    .status(StatusCode::OK)
                                    .header(CONTENT_TYPE, "application/octet-stream")
                                    .header(CACHE_CONTROL, "no-store")
                                    .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                    .body(encode_audio_chunk_binary(&chunk))
                                    .unwrap_or_else(|_| Response::new(Vec::new()));
                            }
                        } else if segments.len() >= 3 && segments[0] == "media-thumb" {
                            if let Ok(png_bytes) =
                                core.render_media_thumbnail(segments[1], segments[2], 320, 180)
                            {
                                return Response::builder()
                                    .status(StatusCode::OK)
                                    .header(CONTENT_TYPE, "image/png")
                                    .header(CACHE_CONTROL, "private, max-age=300")
                                    .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                    .body(png_bytes)
                                    .unwrap_or_else(|_| Response::new(Vec::new()));
                            }
                        } else if segments.len() >= 2 && segments[0] == "library-thumb" {
                            if let Ok(Some(png_bytes)) =
                                core.read_asset_library_thumbnail(segments[1])
                            {
                                return Response::builder()
                                    .status(StatusCode::OK)
                                    .header(CONTENT_TYPE, "image/png")
                                    .header(CACHE_CONTROL, "private, max-age=300")
                                    .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                    .body(png_bytes)
                                    .unwrap_or_else(|_| Response::new(Vec::new()));
                            }
                        }

                        Response::builder()
                            .status(StatusCode::NOT_FOUND)
                            .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(b"media resource not found".to_vec())
                            .unwrap_or_else(|_| Response::new(Vec::new()))
                    }))
                    .unwrap_or_else(|_| {
                        Response::builder()
                            .status(StatusCode::INTERNAL_SERVER_ERROR)
                            .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(b"media render error".to_vec())
                            .unwrap_or_else(|_| Response::new(Vec::new()))
                    });

                    responder.respond(response);
                });
            },
        )
        .invoke_handler(move |invoke| {
            let obs_start = observability::is_otel_enabled().then(Instant::now);
            let command = invoke.message.command().to_string();
            let target_path = extract_input_path(invoke.message.payload());
            if command == "save_project" {
                if let Some(ref path) = target_path {
                    invoke_watcher.record_local_save(path.clone());
                }
            }
            let handled = specta_handler(invoke);
            if let Some(started) = obs_start {
                observability::record_ipc(
                    &command,
                    started.elapsed().as_secs_f64() * 1000.0,
                    handled,
                );
            }
            if command == "open_project" {
                if let Some(path) = target_path {
                    invoke_watcher.watch_opened_path(path);
                }
            }
            handled
        })
        .setup(move |app| {
            let window_configs = app.config().app.windows.clone();
            for window_config in &window_configs {
                let window_builder = apply_platform_titlebar(WebviewWindowBuilder::from_config(
                    app.handle(),
                    window_config,
                )?);
                let _window = window_builder.build()?;
            }
            builder.mount_events(app);
            setup_watcher.spawn_background_loop(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Shitateya Tauri application");
    observability::shutdown();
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

        let full_session = headless::McpSession::with_exposure(
            &app,
            shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
        );
        let tools_resp = full_session
            .handle_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
            .expect("tools/list returns response");
        let tools = tools_resp["result"]["tools"]
            .as_array()
            .expect("tools array");
        assert!(tools.len() >= 34);
        assert!(tools.iter().all(|t| {
            !t["name"]
                .as_str()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .contains("lyric")
        }));

        let project_path = std::env::temp_dir().join(format!(
            "shitateya_mcp_full_session_{}.sht",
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
                "name": "MCP Universal Studio",
                "width": 1080,
                "height": 1920,
                "fps": 30
            }),
        );
        assert_eq!(created["project"]["name"], "MCP Universal Studio");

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
        // Append two clips with start_ms: 0 -> second must serially snap to 4000ms without overlap
        call(
            11,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "id": "clip_collage_1",
                "name": "Memory Snapshot 1",
                "source_path": "/tmp/virtual_snapshot_1.png",
                "start_ms": 0,
                "duration_ms": 4000
            }),
        );
        let after_second = call(
            12,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "id": "clip_collage_2",
                "name": "Memory Snapshot 2",
                "source_path": "/tmp/virtual_snapshot_2.png",
                "start_ms": 0,
                "duration_ms": 3000
            }),
        );
        let v3_clips = after_second["timeline"]["tracks"]
            .as_array()
            .expect("tracks")
            .iter()
            .find(|t| t["id"] == "v3")
            .expect("v3 track")["clips"]
            .as_array()
            .expect("clips");
        assert_eq!(v3_clips.len(), 2);
        assert_eq!(v3_clips[0]["start_ms"], 0);
        assert_eq!(v3_clips[1]["start_ms"], 4000);

        // Keyframe & Effect stack
        call(
            13,
            "upsert_clip_keyframe",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "clip_id": "clip_collage_1",
                "id": "kf_zoom_1",
                "property": "zoom",
                "time_ms": 0,
                "value": 1.0,
                "easing": "ease_in_out"
            }),
        );
        call(
            14,
            "add_clip_effect",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "clip_id": "clip_collage_1",
                "id": "eff_border_1",
                "kind": "border",
                "intensity": 6.0,
                "color_hex": "#ffffff"
            }),
        );
        // Split clip_collage_1 at 2000ms
        let split_res = call(
            15,
            "split_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v3",
                "clip_id": "clip_collage_1",
                "split_at_ms": 2000
            }),
        );
        assert!(!split_res["right_clip_id"].as_str().unwrap_or("").is_empty());

        call(
            16,
            "upsert_subtitle_cue",
            json!({
                "project_path": path_str,
                "track_id": "sub_1",
                "id": "cue_1",
                "start_ms": 500,
                "end_ms": 3500,
                "text": "Golden hour memories",
                "style": {
                    "font_size": 48,
                    "position": "bottom",
                    "animation": "fade"
                }
            }),
        );
        let srt_res = call(
            17,
            "export_subtitles_srt",
            json!({ "project_path": path_str }),
        );
        assert!(srt_res["srt"]
            .as_str()
            .unwrap_or("")
            .contains("Golden hour memories"));

        let frame_out =
            std::env::temp_dir().join(format!("shitateya_mcp_frame_{}.png", std::process::id()));
        let frame_res = call(
            18,
            "render_timeline_frame",
            json!({
                "project_path": path_str,
                "time_ms": 1000,
                "output_path": frame_out.to_string_lossy()
            }),
        );
        assert!(frame_res["byte_size"].as_u64().unwrap_or(0) > 64);
        assert!(frame_out.is_file());
        let _ = std::fs::remove_file(&frame_out);

        let preset_switched = call(
            19,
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

        // CLI inspect & apply against the same .sht file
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
            .expect("GUI loads initial .sht bundle");
        watcher.watch_opened_path(path_str.clone());
        assert!(watcher.poll_once(&gui_state).is_none());

        thread::sleep(Duration::from_millis(20));
        assert_eq!(
            headless::run_cli(&[
                "apply".to_string(),
                path_str.clone(),
                "add_layer".to_string(),
                r##"{"name":"AI Accent","kind":"solid_fill","fill_hex":"#3b82f6"}"##.to_string(),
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

    #[test]
    fn high_res_and_mismatched_extension_images_render_safely_in_background() {
        use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};
        use shitateya_core::features::render::domain::ImageExportFormat;

        let caller_thread = thread::current().id();
        let worker_thread = tauri::async_runtime::block_on(async {
            crate::commands::run_blocking(|| Ok(thread::current().id())).await
        })
        .expect("run_blocking should execute on worker thread");
        assert_ne!(worker_thread, caller_thread);

        let panic_err = tauri::async_runtime::block_on(async {
            crate::commands::run_blocking::<(), _>(|| panic!("simulated decoder panic")).await
        })
        .expect_err("panic inside run_blocking must convert to AppError without aborting");
        assert!(format!("{panic_err:?}").contains("Internal panic"));

        let tmp_dir = std::env::temp_dir().join(format!(
            "shitateya_image_add_regression_{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&tmp_dir).expect("create temp test dir");

        let app = ShitateyaApp::with_in_memory_presets();
        let created = app
            .create_project(
                "HighRes Image Safety".to_string(),
                CanvasSpec {
                    width: 2400,
                    height: 1600,
                    fps: 30,
                    background_hex: "#141518".to_string(),
                },
                "gui",
            )
            .expect("create high-res project");
        let project_id = created.document.id.clone();

        // Create a real PNG image saved with a `.jpg` extension (common real-world mismatch)
        let png_as_jpg = tmp_dir.join("renamed_screenshot.jpg");
        let mut seed_project = app
            .create_project(
                "Seed Image".to_string(),
                CanvasSpec {
                    width: 2400,
                    height: 1600,
                    fps: 30,
                    background_hex: "#336699".to_string(),
                },
                "gui",
            )
            .expect("create seed project");
        seed_project = app
            .add_solid_fill_layer(
                &seed_project.document.id,
                "Color Card".to_string(),
                "#c85a32".to_string(),
                "gui",
            )
            .expect("add seed layer");
        app.export_project_image(
            &seed_project.document.id,
            &png_as_jpg.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("write PNG bytes into .jpg path");

        // Probe and add the mismatched-extension high-res image
        let (after_media, added_assets) = app
            .add_media_assets(
                &project_id,
                &[png_as_jpg.to_string_lossy().to_string()],
                "gui",
            )
            .expect("media probe must handle mismatched extension via content sniffing");
        assert_eq!(added_assets.len(), 1);
        assert_eq!(added_assets[0].width, Some(2400));
        assert_eq!(added_assets[0].height, Some(1600));
        assert_eq!(after_media.document.media_pool.len(), 1);

        let after_layer = app
            .add_layer(
                &project_id,
                "HighRes Photo".to_string(),
                LayerKind::Image,
                Some(png_as_jpg.to_string_lossy().to_string()),
                "gui",
            )
            .expect("add image layer");
        assert_eq!(after_layer.document.layers.len(), 1);

        // Bounded GUI preview scales down cleanly without losing aspect ratio
        let bounded = app
            .render_project_preview_bounded(&project_id, 1200)
            .expect("bounded preview should render cleanly");
        assert!(bounded.width <= 1200 && bounded.height <= 1200);
        assert_eq!(bounded.width, 1200);
        assert_eq!(bounded.height, 800);
        assert!(!bounded.bytes.is_empty());

        // Histogram runs bounded & fast
        let hist = app
            .get_photo_histogram(&project_id)
            .expect("histogram should succeed");
        assert!(hist.pixel_count > 0);
        assert_eq!(hist.r.len(), 256);

        // Full export preserves original 2400x1600 canvas resolution
        let export_out = tmp_dir.join("exported_full.png");
        let exported = app
            .export_project_image(
                &project_id,
                &export_out.to_string_lossy(),
                ImageExportFormat::Png,
            )
            .expect("full export preserves canvas resolution");
        assert_eq!(exported.width, 2400);
        assert_eq!(exported.height, 1600);

        // Corrupted image file must return Err cleanly without panicking
        let corrupt_path = tmp_dir.join("corrupted.png");
        std::fs::write(&corrupt_path, b"not-a-valid-png-payload").expect("write corrupt file");
        assert!(app
            .add_media_assets(
                &project_id,
                &[corrupt_path.to_string_lossy().to_string()],
                "gui"
            )
            .is_err());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn pro_edits_tauri_ipc_beat_detection_dto_and_async_blocking_contract() {
        use std::sync::Arc;

        use shitateya_core::features::project::domain::CanvasSpec;
        use shitateya_core::features::timeline::adapters::BeatDetectionAdapter;
        use shitateya_core::features::timeline::domain::BeatDetectionOptions;

        use crate::contracts::{DetectAudioBeatsInput, DetectAudioBeatsResultDto};

        let app = Arc::new(ShitateyaApp::with_in_memory_presets());
        let created = app
            .create_project(
                "ProEdits IPC Contract".to_string(),
                CanvasSpec {
                    width: 1080,
                    height: 1920,
                    fps: 30,
                    background_hex: "#141518".to_string(),
                },
                "gui",
            )
            .expect("project created");
        let project_id = created.document.id.clone();

        let tmp_wav =
            std::env::temp_dir().join(format!("shitateya_ipc_beats_{}.wav", std::process::id()));
        let sample_rate: u32 = 22_050;
        let num_samples = (sample_rate * 3) as usize;
        let mut pcm: Vec<i16> = vec![0; num_samples];
        for beat_idx in 0..6usize {
            let start = beat_idx * (sample_rate as usize / 2);
            let len = sample_rate as usize / 40;
            for offset in 0..len {
                if start + offset >= num_samples {
                    break;
                }
                let env = 1.0 - (offset as f64 / len as f64);
                let t = offset as f64 / f64::from(sample_rate);
                let s = (2.0 * std::f64::consts::PI * 880.0 * t).sin() * env * 0.92;
                pcm[start + offset] = (s * f64::from(i16::MAX)) as i16;
            }
        }
        let data_bytes = (pcm.len() * 2) as u32;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for s in pcm {
            wav.extend_from_slice(&s.to_le_bytes());
        }
        std::fs::write(&tmp_wav, wav).expect("wav written");

        // Exact JSON payload shape sent by `src/features/timeline/proEditsStore.ts`
        let ui_payload = json!({
            "projectId": project_id,
            "sourcePath": tmp_wav.to_string_lossy(),
            "timelineOffsetMs": 250,
            "maxDurationMs": 3000,
            "sensitivity": 1.5,
            "replaceExistingBeats": true
        });
        let parsed: DetectAudioBeatsInput =
            serde_json::from_value(ui_payload).expect("UI beat payload deserializes cleanly");
        assert_eq!(parsed.timeline_offset_ms, Some(250));
        assert_eq!(parsed.max_duration_ms, Some(3000));

        if BeatDetectionAdapter::is_ffmpeg_available() {
            let caller_thread = thread::current().id();
            let core_for_worker = Arc::clone(&app);
            let (worker_thread, result_dto) = tauri::async_runtime::block_on(async {
                crate::commands::run_blocking(move || {
                    let defaults = BeatDetectionOptions::default();
                    let offset_ms = parsed
                        .timeline_offset_ms
                        .unwrap_or(defaults.timeline_offset_ms);
                    let options = BeatDetectionOptions {
                        timeline_offset_ms: offset_ms,
                        source_in_ms: parsed.source_in_ms.unwrap_or(defaults.source_in_ms),
                        max_duration_ms: parsed.max_duration_ms.or(defaults.max_duration_ms),
                        min_beat_interval_ms: parsed
                            .min_beat_interval_ms
                            .unwrap_or(defaults.min_beat_interval_ms),
                        sensitivity: parsed.sensitivity.unwrap_or(defaults.sensitivity),
                        marker_color_hex: parsed
                            .marker_color_hex
                            .unwrap_or(defaults.marker_color_hex),
                        replace_existing_beats: parsed
                            .replace_existing_beats
                            .unwrap_or(defaults.replace_existing_beats),
                    };
                    let (seq, detected) = core_for_worker.detect_audio_beats_to_markers(
                        &parsed.project_id,
                        &parsed.source_path,
                        &options,
                        "gui",
                    )?;
                    let beat_times_ms = detected
                        .beat_times_ms
                        .into_iter()
                        .map(|t| t.saturating_add(offset_ms))
                        .collect();
                    let downbeat_times_ms = detected
                        .downbeat_times_ms
                        .into_iter()
                        .map(|t| t.saturating_add(offset_ms))
                        .collect();
                    let dto = DetectAudioBeatsResultDto {
                        source_path: detected.source_path,
                        estimated_bpm: detected.estimated_bpm,
                        beat_times_ms,
                        downbeat_times_ms: Some(downbeat_times_ms),
                        beat_positions_in_bar: Some(detected.beat_positions_in_bar),
                        bar_numbers: Some(detected.bar_numbers),
                        analyzed_duration_ms: detected.analyzed_duration_ms,
                        timeline: crate::contracts::TimelineSnapshotDto {
                            project_id: seq.project_id,
                            width: seq.width,
                            height: seq.height,
                            fps: seq.fps,
                            fps_num: seq.fps_num,
                            fps_den: seq.fps_den,
                            drop_frame_timecode: seq.drop_frame_timecode.then_some(true),
                            total_duration_ms: 0,
                            active_mix_preset: crate::contracts::AudioMixPresetDto::FullMix,
                            audible_track_ids: Vec::new(),
                            tracks: Vec::new(),
                            ducking_rules: Vec::new(),
                            adjustment_clips: Some(Vec::new()),
                            trim_paths: Some(Vec::new()),
                            particle_layers: Some(Vec::new()),
                            depth_camera: None,
                            clip_depth_planes: Some(std::collections::BTreeMap::new()),
                            audio_split_edits: Some(Vec::new()),
                            speed_ramps: Some(Vec::new()),
                            styled_transitions: Some(Vec::new()),
                            markers: Some(
                                seq.markers
                                    .into_iter()
                                    .map(|m| crate::contracts::TimelineMarkerDto {
                                        id: m.id,
                                        time_ms: m.time_ms,
                                        label: m.label,
                                        color_hex: m.color_hex,
                                        kind: Some(crate::contracts::TimelineMarkerKindDto::Beat),
                                        beat_in_bar: m.beat_in_bar,
                                        bar_number: m.bar_number,
                                    })
                                    .collect(),
                            ),
                            custom_luts: None,
                            default_karaoke_subtitle: None,
                            track_voice_cleanup: None,
                            compound_definitions: None,
                            compound_instance_metadata: None,
                            clip_track_mattes: None,
                            revision: seq.revision,
                        },
                    };
                    Ok((thread::current().id(), dto))
                })
                .await
            })
            .expect("beat detection runs cleanly inside run_blocking");
            assert_ne!(worker_thread, caller_thread);

            let serialized = serde_json::to_value(&result_dto).expect("serialize result DTO");
            let bpm = serialized["estimatedBpm"].as_f64().unwrap_or(0.0);
            assert!(
                (115.0..=125.0).contains(&bpm),
                "expected ~120 BPM, got {bpm}"
            );
            let times = serialized["beatTimesMs"].as_array().expect("beatTimesMs");
            assert!(times.len() >= 4);
            assert!(times[0].as_u64().unwrap_or(0) >= 250);
        }

        let _ = std::fs::remove_file(&tmp_wav);
    }
}
