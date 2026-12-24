pub mod agent_bridge;
pub mod alpha_matting;
pub mod asset_library;
pub mod audio_dsp;
pub mod audio_playback;
pub mod color_transfer_lut;
pub mod photo;
pub mod presets;
pub mod project_hub;
pub mod scene3d;
pub mod scene_presets;
pub mod timeline;

use std::panic::{self, AssertUnwindSafe};
use std::sync::{Arc, Mutex};

use shitateya_core::app::ShitateyaApp;

use crate::contracts::AppError;
use crate::media_http_server::MediaHttpServer;
use crate::native_audio::NativeAudioEngine;

pub struct AppState {
    pub core: Arc<ShitateyaApp>,
    pub launch_project_path: Mutex<Option<String>>,
    pub media_http_server: Option<Arc<MediaHttpServer>>,
    pub native_audio: Arc<NativeAudioEngine>,
}

impl AppState {
    pub fn with_launch_path(launch_project_path: Option<String>) -> Self {
        Self::with_services(launch_project_path, false)
    }

    pub fn with_desktop_services(launch_project_path: Option<String>) -> Self {
        Self::with_services(launch_project_path, true)
    }

    fn with_services(launch_project_path: Option<String>, start_http_server: bool) -> Self {
        let core = Arc::new(ShitateyaApp::new());
        let media_http_server = if start_http_server {
            match MediaHttpServer::start(Arc::clone(&core)) {
                Ok(server) => Some(Arc::new(server)),
                Err(err) => {
                    eprintln!("[shitateya] media HTTP server startup failed: {err}");
                    None
                }
            }
        } else {
            None
        };
        let native_audio = Arc::new(NativeAudioEngine::new(Arc::clone(&core)));
        Self {
            core,
            launch_project_path: Mutex::new(launch_project_path),
            media_http_server,
            native_audio,
        }
    }

    pub fn media_base_url(&self) -> Option<String> {
        self.media_http_server
            .as_ref()
            .map(|server| server.base_url().to_string())
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::with_launch_path(None)
    }
}

/// Executes blocking I/O, image decoding, rendering, or FFmpeg work on Tauri's
/// blocking thread pool (off the GTK/WebKit main thread) with panic isolation so
/// malformed files or heavy media never freeze or abort the desktop GUI.
pub async fn run_blocking<T, F>(task: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        match panic::catch_unwind(AssertUnwindSafe(task)) {
            Ok(result) => result,
            Err(_) => Err(AppError::IoError(
                "Internal panic while processing media operation".to_string(),
            )),
        }
    })
    .await
    .map_err(|err| AppError::IoError(format!("Background media task failed: {err}")))?
}
