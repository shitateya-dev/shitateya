pub mod agent_bridge;
pub mod photo;
pub mod presets;
pub mod timeline;

use std::sync::Mutex;

use shitateya_core::app::ShitateyaApp;

pub struct AppState {
    pub core: ShitateyaApp,
    pub launch_project_path: Mutex<Option<String>>,
}

impl AppState {
    pub fn with_launch_path(launch_project_path: Option<String>) -> Self {
        Self {
            core: ShitateyaApp::new(),
            launch_project_path: Mutex::new(launch_project_path),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::with_launch_path(None)
    }
}
