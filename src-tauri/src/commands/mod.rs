pub mod agent_bridge;
pub mod photo;
pub mod timeline;

use shitateya_core::app::ShitateyaApp;

pub struct AppState {
    pub core: ShitateyaApp,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            core: ShitateyaApp::new(),
        }
    }
}
