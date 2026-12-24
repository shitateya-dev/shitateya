//! Single source of truth for Rust <-> TypeScript IPC contracts.
//!
//! All numeric sizes/timestamps use JS-safe `u32` / `i32` / `f64` or ISO-8601 `String`.
//! Raw pixel images are transferred via custom protocol (`shitateya-media://`) rather
//! than JSON IPC payloads.

pub mod agent_bridge;
pub mod alpha_matting;
pub mod asset_library;
pub mod audio_playback;
pub mod audio_stems;
pub mod color_transfer_lut;
pub mod content_aware_fill;
pub mod error;
pub mod photo;
pub mod photo_restoration;
pub mod pitch_time_stretch;
pub mod presets;
pub mod project_hub;
pub mod scene_presets;
pub mod spectral_denoise;
pub mod timeline;

pub use agent_bridge::*;
pub use alpha_matting::*;
pub use asset_library::*;
pub use audio_playback::*;
pub use audio_stems::*;
pub use color_transfer_lut::*;
pub use content_aware_fill::*;
pub use error::AppError;
pub use photo::*;
pub use photo_restoration::*;
pub use pitch_time_stretch::*;
pub use presets::*;
pub use project_hub::*;
pub use scene_presets::*;
pub use spectral_denoise::*;
pub use timeline::*;
