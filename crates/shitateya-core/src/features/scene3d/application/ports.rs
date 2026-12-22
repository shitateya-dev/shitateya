use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::{RgbaImageBuffer, Scene3DError};

/// Target container/codec profile when encoding rendered 3D PNG frames to video.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoExportFormat {
    /// Standard H.264 MP4 (`yuv420p`, broad player compatibility).
    Mp4H264,
    /// Transparent-capable VP9 WebM (`yuva420p` alpha channel preserved).
    WebmVp9Alpha,
}

/// Request passed to the video encoding port to turn numbered PNG frames into a video file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEncodeRequest {
    pub frames_dir: String,
    pub frame_pattern: String,
    pub output_path: String,
    pub fps: u32,
    pub format: VideoExportFormat,
}

/// Outbound port for loading 3D assets/background images and saving rendered PNG frames.
pub trait Scene3DAssetPort: Send + Sync {
    fn read_bytes(&self, path: &str) -> Result<Vec<u8>, Scene3DError>;

    fn read_rgba_image(&self, path: &str) -> Result<RgbaImageBuffer, Scene3DError>;

    /// Decodes an embedded image byte slice (PNG/JPEG/WebP) into a straight-alpha RGBA8 buffer.
    fn decode_image_bytes(&self, _bytes: &[u8]) -> Option<RgbaImageBuffer> {
        None
    }

    fn write_png(&self, path: &str, image: &RgbaImageBuffer) -> Result<(), Scene3DError>;
}

/// Outbound port for managing temporary PNG sequence folders and encoding video streams.
pub trait Scene3DVideoExportPort: Send + Sync {
    fn create_temp_sequence_dir(&self, label: &str) -> Result<String, Scene3DError>;

    fn cleanup_temp_sequence_dir(&self, dir: &str);

    fn encode_image_sequence(&self, request: &VideoEncodeRequest) -> Result<(), Scene3DError>;
}
