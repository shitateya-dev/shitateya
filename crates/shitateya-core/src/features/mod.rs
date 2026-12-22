//! Vertical feature slices. Each slice is isolated from sibling slices and
//! exposes `domain` and `application`; `adapters` stay crate-private and are
//! wired exclusively from `crate::app`.

pub mod agent_bridge;
pub mod asset_library;
pub mod audio_dsp;
pub mod presets;
pub mod project;
pub mod render;
pub mod scene3d;
pub mod timeline;
