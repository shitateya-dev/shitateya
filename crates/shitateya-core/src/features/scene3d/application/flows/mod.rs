use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::features::scene3d::application::ports::{
    Scene3DAssetPort, Scene3DVideoExportPort, VideoEncodeRequest, VideoExportFormat,
};
use crate::features::scene3d::domain::{
    extract_obj_mtllibs, parse_glb_bytes_with_texture_decoder, parse_gltf_bytes_with_resolvers,
    parse_mtl_str_with_textures_and_normals, parse_obj_str_with_materials_textures_and_normals,
    parse_stl_bytes, render_scene_frame, render_scene_over_background, Material3D, Mesh3D,
    MeshMaterial3D, MeshTexture3D, NormalMapBinding3D, RenderSettings, RgbaImageBuffer, Scene3D,
    Scene3DError, SceneObject3D, Transform3D,
};

/// Result metadata for a rendered single 3D PNG frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderFrameOutcome {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub opaque_pixels: usize,
    pub time_sec: f64,
}

/// Result metadata for an exported numbered PNG image sequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportSequenceOutcome {
    pub output_dir: String,
    pub frame_paths: Vec<String>,
    pub frame_count: u32,
    pub width: u32,
    pub height: u32,
}

/// Result metadata for an exported 3D animation video file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExportVideoOutcome {
    pub output_path: String,
    pub frame_count: u32,
    pub fps: u32,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub format: VideoExportFormat,
}

/// Application workflows for loading `.obj`/`.glb` 3D assets, rendering frames at time `t`,
/// compositing 3D layers onto photo/video RGBA8 backgrounds, and exporting PNG sequences or video.
pub struct Scene3DFlows<'a> {
    assets: &'a dyn Scene3DAssetPort,
    video: &'a dyn Scene3DVideoExportPort,
}

impl<'a> Scene3DFlows<'a> {
    pub fn new(assets: &'a dyn Scene3DAssetPort, video: &'a dyn Scene3DVideoExportPort) -> Self {
        Self { assets, video }
    }

    /// Loads and parses a Wavefront `.obj`, glTF 2.0 `.glb`/`.gltf`, or `.stl` mesh from `path`.
    pub fn load_mesh_from_file(&self, path: &str) -> Result<Mesh3D, Scene3DError> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(Scene3DError::InvalidConfig(
                "3D model path must not be empty".to_string(),
            ));
        }

        let bytes = self.assets.read_bytes(trimmed)?;
        let lower = trimmed.to_ascii_lowercase();
        let label = extract_file_stem(trimmed);
        let parent_dir = trimmed
            .rfind(['/', '\\'])
            .map(|idx| &trimmed[..idx])
            .unwrap_or("");

        if lower.ends_with(".obj") {
            let source = std::str::from_utf8(&bytes).map_err(|err| {
                Scene3DError::ParseError(format!("OBJ file is not valid UTF-8: {err}"))
            })?;
            let mut mtl_materials: BTreeMap<String, MeshMaterial3D> = BTreeMap::new();
            let mut mtl_normal_maps: BTreeMap<String, NormalMapBinding3D> = BTreeMap::new();
            let mut mtl_textures: Vec<MeshTexture3D> = Vec::new();
            for mtl_rel in extract_obj_mtllibs(source) {
                let mtl_path = join_relative_path(parent_dir, &mtl_rel);
                let mtl_parent = mtl_path
                    .rfind(['/', '\\'])
                    .map(|idx| &mtl_path[..idx])
                    .unwrap_or(parent_dir);
                if let Ok(mtl_bytes) = self.assets.read_bytes(&mtl_path) {
                    if let Ok(mtl_str) = std::str::from_utf8(&mtl_bytes) {
                        let tex_offset = mtl_textures.len() as u32;
                        let (mut mats, mut norms, textures) =
                            parse_mtl_str_with_textures_and_normals(mtl_str, |tex_rel| {
                                let tex_path = join_relative_path(mtl_parent, tex_rel);
                                let tex_bytes = self
                                    .assets
                                    .read_bytes(&tex_path)
                                    .or_else(|_| {
                                        self.assets
                                            .read_bytes(&join_relative_path(parent_dir, tex_rel))
                                    })
                                    .ok()?;
                                let decoded = self
                                    .assets
                                    .decode_image_bytes(&tex_bytes)?
                                    .to_straight_rgba();
                                Some(MeshTexture3D {
                                    width: decoded.width,
                                    height: decoded.height,
                                    pixels: decoded.pixels,
                                })
                            });
                        for mat in mats.values_mut() {
                            if let Some(idx) = mat.base_color_texture {
                                mat.base_color_texture = Some(idx + tex_offset);
                            }
                            if let Some(idx) = mat.emissive_texture {
                                mat.emissive_texture = Some(idx + tex_offset);
                            }
                        }
                        for nm in norms.values_mut() {
                            nm.texture_index += tex_offset;
                        }
                        mtl_textures.extend(textures);
                        mtl_materials.extend(mats);
                        mtl_normal_maps.extend(norms);
                    }
                }
            }
            parse_obj_str_with_materials_textures_and_normals(
                source,
                &label,
                &mtl_materials,
                &mtl_normal_maps,
                &mtl_textures,
            )
        } else if lower.ends_with(".glb") {
            parse_glb_bytes_with_texture_decoder(&bytes, &label, |img_bytes| {
                let decoded = self
                    .assets
                    .decode_image_bytes(img_bytes)?
                    .to_straight_rgba();
                Some(MeshTexture3D {
                    width: decoded.width,
                    height: decoded.height,
                    pixels: decoded.pixels,
                })
            })
        } else if lower.ends_with(".gltf") {
            parse_gltf_bytes_with_resolvers(
                &bytes,
                &label,
                |rel_uri| {
                    let resolved = join_relative_path(parent_dir, rel_uri);
                    self.assets.read_bytes(&resolved)
                },
                |img_bytes| {
                    let decoded = self
                        .assets
                        .decode_image_bytes(img_bytes)?
                        .to_straight_rgba();
                    Some(MeshTexture3D {
                        width: decoded.width,
                        height: decoded.height,
                        pixels: decoded.pixels,
                    })
                },
            )
        } else if lower.ends_with(".stl") {
            parse_stl_bytes(&bytes, &label)
        } else {
            Err(Scene3DError::ParseError(format!(
                "unsupported 3D model extension for '{trimmed}' (supported: .obj, .glb, .gltf, .stl)"
            )))
        }
    }

    /// Loads a `.obj`/`.glb` file and constructs a ready-to-add `SceneObject3D`.
    pub fn load_scene_object_from_file(
        &self,
        id: impl Into<String>,
        name: impl Into<String>,
        path: &str,
        transform: Transform3D,
        material: Material3D,
    ) -> Result<SceneObject3D, Scene3DError> {
        let mesh = self.load_mesh_from_file(path)?;
        let mut obj = SceneObject3D::new(id, name, mesh);
        obj.transform = transform;
        obj.material = material;
        obj.validate()?;
        Ok(obj)
    }

    /// Renders a single 3D frame at `time_sec` into an in-memory `RgbaImageBuffer`.
    pub fn render_frame(
        &self,
        scene: &Scene3D,
        time_sec: f64,
        settings: &RenderSettings,
    ) -> Result<RgbaImageBuffer, Scene3DError> {
        render_scene_frame(scene, time_sec, settings)
    }

    /// Renders a single 3D frame at `time_sec` and saves it as a PNG file.
    pub fn render_frame_to_png(
        &self,
        scene: &Scene3D,
        time_sec: f64,
        settings: &RenderSettings,
        output_path: &str,
    ) -> Result<RenderFrameOutcome, Scene3DError> {
        validate_non_empty_path(output_path, "output_path")?;
        let buffer = render_scene_frame(scene, time_sec, settings)?;
        self.assets.write_png(output_path, &buffer)?;
        Ok(RenderFrameOutcome {
            output_path: output_path.to_string(),
            width: buffer.width,
            height: buffer.height,
            opaque_pixels: buffer.opaque_pixel_count(0),
            time_sec,
        })
    }

    /// Composites a 3D frame at `time_sec` over an in-memory RGBA8 photo/video frame.
    pub fn render_frame_over_rgba(
        &self,
        scene: &Scene3D,
        time_sec: f64,
        background: &RgbaImageBuffer,
        supersample: u8,
    ) -> Result<RgbaImageBuffer, Scene3DError> {
        render_scene_over_background(scene, time_sec, background, supersample)
    }

    /// Non-destructively composites a 3D frame at `time_sec` over a background image file
    /// and saves the composited result as a new PNG file.
    pub fn render_frame_over_image_file(
        &self,
        scene: &Scene3D,
        time_sec: f64,
        background_path: &str,
        output_path: &str,
        supersample: u8,
    ) -> Result<RenderFrameOutcome, Scene3DError> {
        validate_non_empty_path(background_path, "background_path")?;
        validate_non_empty_path(output_path, "output_path")?;
        if background_path.trim() == output_path.trim() {
            return Err(Scene3DError::InvalidConfig(
                "output_path must differ from background_path to preserve non-destructive editing"
                    .to_string(),
            ));
        }

        let background = self.assets.read_rgba_image(background_path)?;
        let composited = render_scene_over_background(scene, time_sec, &background, supersample)?;
        self.assets.write_png(output_path, &composited)?;

        Ok(RenderFrameOutcome {
            output_path: output_path.to_string(),
            width: composited.width,
            height: composited.height,
            opaque_pixels: composited.opaque_pixel_count(0),
            time_sec,
        })
    }

    /// Exports a numbered PNG frame sequence (`frame_000001.png` .. `frame_NNNNNN.png`)
    /// spanning `[start_sec, start_sec + duration_sec]` at `fps`.
    #[allow(clippy::too_many_arguments)]
    pub fn export_png_sequence(
        &self,
        scene: &Scene3D,
        start_sec: f64,
        duration_sec: f64,
        fps: u32,
        settings: &RenderSettings,
        output_dir: &str,
        background_override: Option<&RgbaImageBuffer>,
    ) -> Result<ExportSequenceOutcome, Scene3DError> {
        validate_non_empty_path(output_dir, "output_dir")?;
        let frame_count = compute_frame_count(start_sec, duration_sec, fps)?;
        scene.validate()?;
        settings.validate()?;

        let (width, height) = match background_override {
            Some(bg) => (bg.width, bg.height),
            None => (settings.width, settings.height),
        };

        let mut frame_paths = Vec::with_capacity(frame_count as usize);
        let trimmed_dir = output_dir.trim_end_matches('/');

        for idx in 0..frame_count {
            let time_sec = start_sec + f64::from(idx) / f64::from(fps);
            let frame = match background_override {
                Some(bg) => {
                    render_scene_over_background(scene, time_sec, bg, settings.supersample)?
                }
                None => render_scene_frame(scene, time_sec, settings)?,
            };
            let frame_path = format!("{trimmed_dir}/frame_{:06}.png", idx + 1);
            self.assets.write_png(&frame_path, &frame)?;
            frame_paths.push(frame_path);
        }

        Ok(ExportSequenceOutcome {
            output_dir: output_dir.to_string(),
            frame_paths,
            frame_count,
            width,
            height,
        })
    }

    /// Renders a 3D animation sequence and encodes it into an MP4 or alpha-enabled WebM video.
    #[allow(clippy::too_many_arguments)]
    pub fn export_animation_video(
        &self,
        scene: &Scene3D,
        start_sec: f64,
        duration_sec: f64,
        fps: u32,
        settings: &RenderSettings,
        output_path: &str,
        format: VideoExportFormat,
        background_image_path: Option<&str>,
    ) -> Result<ExportVideoOutcome, Scene3DError> {
        validate_non_empty_path(output_path, "output_path")?;
        if let Some(bg_path) = background_image_path {
            validate_non_empty_path(bg_path, "background_image_path")?;
            if bg_path.trim() == output_path.trim() {
                return Err(Scene3DError::InvalidConfig(
                    "output_path must differ from background_image_path".to_string(),
                ));
            }
        }

        let _ = compute_frame_count(start_sec, duration_sec, fps)?;
        let bg_buffer = match background_image_path {
            Some(path) => Some(self.assets.read_rgba_image(path)?),
            None => None,
        };

        let temp_dir = self.video.create_temp_sequence_dir("scene3d_export")?;
        let sequence_result = self.export_png_sequence(
            scene,
            start_sec,
            duration_sec,
            fps,
            settings,
            &temp_dir,
            bg_buffer.as_ref(),
        );

        let seq = match sequence_result {
            Ok(seq) => seq,
            Err(err) => {
                self.video.cleanup_temp_sequence_dir(&temp_dir);
                return Err(err);
            }
        };

        let encode_req = VideoEncodeRequest {
            frames_dir: temp_dir.clone(),
            frame_pattern: "frame_%06d.png".to_string(),
            output_path: output_path.to_string(),
            fps,
            format,
        };

        let encode_res = self.video.encode_image_sequence(&encode_req);
        self.video.cleanup_temp_sequence_dir(&temp_dir);
        encode_res?;

        Ok(ExportVideoOutcome {
            output_path: output_path.to_string(),
            frame_count: seq.frame_count,
            fps,
            duration_sec,
            width: seq.width,
            height: seq.height,
            format,
        })
    }
}

fn validate_non_empty_path(path: &str, label: &str) -> Result<(), Scene3DError> {
    if path.trim().is_empty() {
        return Err(Scene3DError::InvalidConfig(format!(
            "{label} must not be empty"
        )));
    }
    Ok(())
}

fn compute_frame_count(start_sec: f64, duration_sec: f64, fps: u32) -> Result<u32, Scene3DError> {
    if !start_sec.is_finite() || start_sec < 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "start_sec ({start_sec}) must be finite and >= 0"
        )));
    }
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "duration_sec ({duration_sec}) must be finite and > 0"
        )));
    }
    if fps == 0 || fps > 120 {
        return Err(Scene3DError::InvalidConfig(format!(
            "fps ({fps}) must be within 1..=120"
        )));
    }
    let count = (duration_sec * f64::from(fps)).round().max(1.0) as u32;
    Ok(count)
}

fn extract_file_stem(path: &str) -> String {
    let filename = path.rsplit(['/', '\\']).next().unwrap_or(path);
    match filename.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem.to_string(),
        _ => filename.to_string(),
    }
}

fn join_relative_path(parent_dir: &str, rel_path: &str) -> String {
    let normalized = rel_path.replace('\\', "/");
    if parent_dir.is_empty() || normalized.starts_with('/') {
        normalized
    } else {
        format!("{parent_dir}/{normalized}")
    }
}
