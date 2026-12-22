//! Composition-Root bridges for the Cross-Project Shared Asset Library:
//! - `Scene3dLibraryInspector`: extracts 3D mesh geometry specs and renders 256x256
//!   studio thumbnails via `Scene3dRenderBridge` without cross-feature imports.
//! - `AppProjectAssetImporter`: imports a stored library asset into a Shitateya project's
//!   MediaPool and records cross-project usage.

use std::io::Cursor;
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;
use std::sync::Arc;

use image::{ImageFormat, Rgba, RgbaImage};

use crate::app::{CoreError, ShitateyaApp};
use crate::features::asset_library::domain::{
    extract_extension_lower, AssetGeometrySpecs, AssetLibraryError, AssetLibraryInspectorPort,
    ProjectAssetImportPort, ProjectImportTarget,
};
use crate::features::scene3d::domain::{
    render_scene_frame, AlphaMode, AmbientLight, BackgroundMode, Camera3D, ColorRgb, ColorRgba,
    DirectionalLight, LightingRig, Material3D, PointLight, RenderSettings, Scene3D, SceneObject3D,
    Transform3D, Vec3,
};

use super::scene3d_bridge::Scene3dRenderBridge;

pub struct Scene3dLibraryInspector {
    scene3d_bridge: Arc<Scene3dRenderBridge>,
}

impl Scene3dLibraryInspector {
    pub fn new(scene3d_bridge: Arc<Scene3dRenderBridge>) -> Self {
        Self { scene3d_bridge }
    }
}

impl AssetLibraryInspectorPort for Scene3dLibraryInspector {
    fn inspect_3d_geometry(&self, source_path: &str) -> Option<AssetGeometrySpecs> {
        let mesh = panic::catch_unwind(AssertUnwindSafe(|| {
            self.scene3d_bridge.load_mesh_cached(source_path).ok()?
        }))
        .ok()
        .flatten()?;

        let bounds_size = mesh
            .bounds()
            .map(|(min_p, max_p)| {
                let d = max_p - min_p;
                [d.x.abs(), d.y.abs(), d.z.abs()]
            })
            .unwrap_or([0.0, 0.0, 0.0]);

        Some(AssetGeometrySpecs {
            format: extract_extension_lower(source_path).unwrap_or_else(|| "model3d".to_string()),
            vertex_count: mesh.vertices.len().min(u32::MAX as usize) as u32,
            triangle_count: mesh.triangle_count().min(u32::MAX as usize) as u32,
            material_count: mesh.materials.len().min(u32::MAX as usize) as u32,
            bounds_size,
            has_textures: !mesh.textures.is_empty(),
        })
    }

    fn render_3d_thumbnail_png(
        &self,
        source_path: &str,
        width: u32,
        height: u32,
    ) -> Option<Vec<u8>> {
        let mesh = panic::catch_unwind(AssertUnwindSafe(|| {
            self.scene3d_bridge.load_mesh_cached(source_path).ok()?
        }))
        .ok()
        .flatten()?;

        let w = width.clamp(32, 512);
        let h = height.clamp(32, 512);
        let normalized = mesh.normalize_to_bounds(1.85);
        let mut obj = SceneObject3D::new("library_preview", normalized.name.clone(), normalized);
        obj.transform = Transform3D {
            position: Vec3::ZERO,
            rotation_deg: Vec3::new(18.0, 35.0, 0.0),
            scale: Vec3::ONE,
        };
        obj.material = Material3D {
            base_color: ColorRgba::new(0.84, 0.89, 0.96, 1.0),
            metallic: 0.28,
            roughness: 0.38,
            emissive: ColorRgb::BLACK,
            double_sided: true,
        };
        obj.use_mesh_materials = true;

        let scene = Scene3D {
            objects: vec![obj],
            camera: Camera3D {
                position: Vec3::new(0.0, 0.45, 3.25),
                target: Vec3::ZERO,
                up: Vec3::UNIT_Y,
                fov_y_deg: 40.0,
                roll_deg: 0.0,
                near: 0.1,
                far: 100.0,
            },
            camera_keyframes: Vec::new(),
            lighting: LightingRig {
                ambient: AmbientLight {
                    color: ColorRgb::new(0.90, 0.94, 1.0),
                    intensity: 0.38,
                },
                directional_lights: vec![DirectionalLight {
                    direction: Vec3::new(0.55, 0.80, 0.65),
                    color: ColorRgb::new(1.0, 0.98, 0.95),
                    intensity: 1.25,
                    enabled: true,
                }],
                point_lights: vec![PointLight {
                    position: Vec3::new(-2.8, 2.0, 3.0),
                    color: ColorRgb::new(0.75, 0.88, 1.0),
                    intensity: 0.65,
                    range: 14.0,
                    enabled: true,
                }],
                ..LightingRig::default()
            },
            duration_sec: 1.0,
            ..Scene3D::default()
        };

        let settings = RenderSettings {
            width: w,
            height: h,
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: 2,
        };

        let rendered = panic::catch_unwind(AssertUnwindSafe(|| {
            render_scene_frame(&scene, 0.0, &settings).ok()
        }))
        .ok()
        .flatten()?;
        let fg = rendered.to_straight_rgba().pixels;

        let mut canvas = build_studio_gradient_rgba(w, h);
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                let fa = f32::from(fg[idx + 3]) / 255.0;
                if fa <= 0.0 {
                    continue;
                }
                let bg = canvas.get_pixel(x, y);
                let out_r = (f32::from(fg[idx]) * fa + f32::from(bg[0]) * (1.0 - fa))
                    .round()
                    .clamp(0.0, 255.0) as u8;
                let out_g = (f32::from(fg[idx + 1]) * fa + f32::from(bg[1]) * (1.0 - fa))
                    .round()
                    .clamp(0.0, 255.0) as u8;
                let out_b = (f32::from(fg[idx + 2]) * fa + f32::from(bg[2]) * (1.0 - fa))
                    .round()
                    .clamp(0.0, 255.0) as u8;
                canvas.put_pixel(x, y, Rgba([out_r, out_g, out_b, 255]));
            }
        }

        let mut cursor = Cursor::new(Vec::new());
        canvas.write_to(&mut cursor, ImageFormat::Png).ok()?;
        Some(cursor.into_inner())
    }
}

fn build_studio_gradient_rgba(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let w_f = width.max(1) as f32;
    let h_f = height.max(1) as f32;
    for y in 0..height {
        let ty = y as f32 / h_f;
        for x in 0..width {
            let dx = x as f32 / w_f - 0.5;
            let dy = ty - 0.42;
            let glow = (1.0 - (dx * dx + dy * dy).sqrt() * 1.15).clamp(0.0, 1.0);
            let r = (22.0 + glow * 28.0 + (1.0 - ty) * 10.0).clamp(0.0, 255.0) as u8;
            let g = (25.0 + glow * 32.0 + (1.0 - ty) * 12.0).clamp(0.0, 255.0) as u8;
            let b = (34.0 + glow * 42.0 + (1.0 - ty) * 16.0).clamp(0.0, 255.0) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img
}

pub struct AppProjectAssetImporter<'a> {
    app: &'a ShitateyaApp,
}

impl<'a> AppProjectAssetImporter<'a> {
    pub fn new(app: &'a ShitateyaApp) -> Self {
        Self { app }
    }
}

impl ProjectAssetImportPort for AppProjectAssetImporter<'_> {
    fn project_import_target(
        &self,
        project_id: &str,
    ) -> Result<ProjectImportTarget, AssetLibraryError> {
        let snapshot = self
            .app
            .get_project(project_id)
            .map_err(map_core_err_to_library)?;
        let project_dir = snapshot
            .file_path
            .as_deref()
            .and_then(|p| Path::new(p).parent())
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(|dir| dir.to_string_lossy().into_owned());
        let project_label = if !snapshot.document.name.trim().is_empty() {
            snapshot.document.name
        } else {
            snapshot.document.id.clone()
        };
        Ok(ProjectImportTarget {
            project_id: snapshot.document.id,
            project_label,
            project_dir,
        })
    }

    fn register_media_asset(
        &self,
        project_id: &str,
        asset_path: &str,
        source: &str,
    ) -> Result<String, AssetLibraryError> {
        let (_, added) = self
            .app
            .add_media_assets(project_id, &[asset_path.to_string()], source)
            .map_err(map_core_err_to_library)?;
        added
            .into_iter()
            .next()
            .map(|asset| asset.id)
            .ok_or_else(|| {
                AssetLibraryError::Storage(format!(
                    "Failed to register imported library asset '{asset_path}' into project '{project_id}'"
                ))
            })
    }
}

fn map_core_err_to_library(err: CoreError) -> AssetLibraryError {
    match err {
        CoreError::AssetLibrary(e) => e,
        CoreError::Project(crate::features::project::domain::ProjectError::NotFound(msg)) => {
            AssetLibraryError::NotFound(format!("Project not found: {msg}"))
        }
        other => AssetLibraryError::Storage(other.to_string()),
    }
}
