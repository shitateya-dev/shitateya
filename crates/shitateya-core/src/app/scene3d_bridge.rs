//! Composition-Root bridge connecting the pure `scene3d` software rasterizer
//! into `project` (media probing & thumbnails), `render` (Photo 3D layers & PSD),
//! and `timeline` (preview stills & FFmpeg MP4 export) without cross-feature imports.

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::SystemTime;

use image::{ImageFormat, RgbaImage};

use crate::features::project::adapters::HostMediaProbeAdapter;
use crate::features::project::application::ports::MediaProbePort;
use crate::features::project::domain::{MediaAssetKind, ProbedMediaMetadata, ProjectError};
use crate::features::render::application::ports::Model3dRasterizerPort;
use crate::features::render::domain::{
    DecodedLayerImage, Model3dLayerRenderSpec, Model3dRenderEnvPreset, RenderError,
};
use crate::features::scene3d::domain::{
    extract_obj_mtllibs, parse_glb_bytes_with_texture_decoder, parse_gltf_bytes_with_resolvers,
    parse_mtl_str_with_textures, parse_obj_str_with_materials_and_textures, parse_stl_bytes,
    render_single_mesh_into, AlphaMode, AmbientLight, BackgroundMode, Camera3D, ColorRgb,
    ColorRgba, DepthOfFieldConfig, DirectionalLight, LightingRig, Material3D, Mesh3D,
    MeshMaterial3D, MeshTexture3D, PointLight, RasterScratch, RenderSettings, Scene3DError,
    SingleMeshRenderParams, StudioEnvPreset, Transform3D, Vec3,
};
use crate::features::timeline::application::ports::TimelineModel3dRendererPort;
use crate::features::timeline::domain::{Model3dClipSpec, Model3dEnvironmentPreset, TimelineError};

/// Keep enough parsed 3D meshes cached so multi-model timelines (e.g. 10+ 3D numerals) never
/// thrash disk re-reads / glTF re-parsing across concurrent FIFO feeders.
const MAX_CACHED_MESHES: usize = 64;
const MAX_BATCH_PARALLEL_WORKERS: usize = 8;
const DEFAULT_MODEL3D_DURATION_MS: u32 = 3_000;
const DEFAULT_FALLBACK_BASE_COLOR_HEX: &str = "#dbe6f5";

/// Global cap on concurrent helper worker threads spawned across overlapping 3D clip batches
/// so multiple concurrent FIFO feeders never oversubscribe CPU cores.
static ACTIVE_BATCH_HELPERS: AtomicUsize = AtomicUsize::new(0);

struct BatchWorkerPermit {
    extra_workers: usize,
}

impl BatchWorkerPermit {
    fn acquire(desired_extra: usize, max_total_helpers: usize) -> Self {
        let mut granted = 0usize;
        while granted < desired_extra {
            let cur = ACTIVE_BATCH_HELPERS.load(Ordering::Relaxed);
            if cur >= max_total_helpers {
                break;
            }
            if ACTIVE_BATCH_HELPERS
                .compare_exchange_weak(cur, cur + 1, Ordering::AcqRel, Ordering::Relaxed)
                .is_ok()
            {
                granted += 1;
            }
        }
        Self {
            extra_workers: granted,
        }
    }
}

impl Drop for BatchWorkerPermit {
    fn drop(&mut self) {
        if self.extra_workers > 0 {
            ACTIVE_BATCH_HELPERS.fetch_sub(self.extra_workers, Ordering::AcqRel);
        }
    }
}

struct CachedMeshEntry {
    path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    mesh: Arc<Mesh3D>,
}

/// Shared, thread-safe software 3D model rasterizer with bounded parsed-mesh LRU cache.
#[derive(Default)]
pub struct Scene3dRenderBridge {
    mesh_cache: RwLock<VecDeque<CachedMeshEntry>>,
}

impl Scene3dRenderBridge {
    pub fn load_mesh_cached(&self, path: &str) -> Result<Option<Arc<Mesh3D>>, String> {
        let p = Path::new(path);
        let meta = match fs::metadata(p) {
            Ok(m) if m.is_file() => m,
            _ => return Ok(None),
        };
        let file_len = meta.len();
        let modified = meta.modified().ok();

        if let Ok(guard) = self.mesh_cache.read() {
            if let Some(entry) = guard.iter().find(|entry| {
                entry.path == p && entry.file_len == file_len && entry.modified == modified
            }) {
                return Ok(Some(Arc::clone(&entry.mesh)));
            }
        }

        let bytes =
            fs::read(p).map_err(|err| format!("Failed to read 3D model '{path}': {err}"))?;
        let lower = path.trim().to_ascii_lowercase();
        let label = p
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("model3d");

        let decode_img = |img_bytes: &[u8]| -> Option<MeshTexture3D> {
            let decoded = crate::shared::image_io::decode_image_bytes(img_bytes)
                .ok()?
                .to_rgba8();
            let (w, h) = decoded.dimensions();
            Some(MeshTexture3D {
                width: w,
                height: h,
                pixels: decoded.into_raw(),
            })
        };

        let parsed = if lower.ends_with(".glb") {
            parse_glb_bytes_with_texture_decoder(&bytes, label, decode_img)
        } else if lower.ends_with(".gltf") {
            let parent_dir = p.parent().unwrap_or_else(|| Path::new(""));
            parse_gltf_bytes_with_resolvers(
                &bytes,
                label,
                |rel_uri| {
                    let target = parent_dir.join(rel_uri);
                    fs::read(&target).map_err(|err| {
                        Scene3DError::AssetNotFound(format!(
                            "Failed to read external glTF resource '{}' (resolved '{}'): {err}",
                            rel_uri,
                            target.display()
                        ))
                    })
                },
                decode_img,
            )
        } else if lower.ends_with(".stl") {
            parse_stl_bytes(&bytes, label)
        } else if lower.ends_with(".obj") {
            let source = std::str::from_utf8(&bytes)
                .map_err(|err| format!("OBJ file is not valid UTF-8: {err}"))?;
            let mut mtl_materials: BTreeMap<String, MeshMaterial3D> = BTreeMap::new();
            let mut mtl_textures: Vec<MeshTexture3D> = Vec::new();
            if let Some(parent) = p.parent() {
                for mtl_rel in extract_obj_mtllibs(source) {
                    let mtl_path = parent.join(&mtl_rel);
                    let mtl_parent = mtl_path.parent().unwrap_or(parent);
                    if let Ok(mtl_str) = fs::read_to_string(&mtl_path) {
                        let tex_offset = mtl_textures.len() as u32;
                        let (mut mats, textures) =
                            parse_mtl_str_with_textures(&mtl_str, |tex_rel| {
                                let tex_bytes = fs::read(mtl_parent.join(tex_rel))
                                    .or_else(|_| fs::read(parent.join(tex_rel)))
                                    .ok()?;
                                decode_img(&tex_bytes)
                            });
                        for mat in mats.values_mut() {
                            if let Some(idx) = mat.base_color_texture {
                                mat.base_color_texture = Some(idx + tex_offset);
                            }
                            if let Some(idx) = mat.emissive_texture {
                                mat.emissive_texture = Some(idx + tex_offset);
                            }
                        }
                        mtl_textures.extend(textures);
                        mtl_materials.extend(mats);
                    }
                }
            }
            parse_obj_str_with_materials_and_textures(source, label, &mtl_materials, &mtl_textures)
        } else {
            return Err(format!(
                "Unsupported 3D model format for '{path}' (supported: .glb, .gltf, .obj, .stl)"
            ));
        }
        .map_err(|err| err.to_string())?;

        parsed.validate().map_err(|err| err.to_string())?;
        let arc_mesh = Arc::new(parsed);
        if let Ok(mut guard) = self.mesh_cache.write() {
            if let Some(pos) = guard.iter().position(|entry| entry.path == p) {
                guard.remove(pos);
            }
            guard.push_front(CachedMeshEntry {
                path: p.to_path_buf(),
                file_len,
                modified,
                mesh: Arc::clone(&arc_mesh),
            });
            while guard.len() > MAX_CACHED_MESHES {
                guard.pop_back();
            }
        }
        Ok(Some(arc_mesh))
    }

    #[allow(clippy::too_many_arguments)]
    fn render_mesh_rgba_into(
        mesh: &Mesh3D,
        position: [f64; 3],
        rotation_deg: [f64; 3],
        scale: [f64; 3],
        camera_position: [f64; 3],
        camera_target: [f64; 3],
        camera_fov_y_deg: f64,
        camera_roll_deg: f64,
        ambient_intensity: f64,
        key_light_direction: [f64; 3],
        key_light_intensity: f64,
        key_light_color_hex: &str,
        base_color_hex: &str,
        metallic: f64,
        roughness: f64,
        supersample: u8,
        environment_preset: StudioEnvPreset,
        environment_intensity: f64,
        rim_light_intensity: f64,
        ground_shadow_enabled: bool,
        ground_shadow_opacity: f64,
        ground_shadow_softness: f64,
        dof: DepthOfFieldConfig,
        width: u32,
        height: u32,
        allow_internal_parallel: bool,
        scratch: &mut RasterScratch,
        out_pixels: &mut [u8],
    ) -> Result<(), String> {
        let transform = Transform3D {
            position: to_vec3(position),
            rotation_deg: to_vec3(rotation_deg),
            scale: to_vec3(scale),
        };
        let material = Material3D {
            base_color: parse_hex_color_rgba(base_color_hex),
            metallic: (metallic as f32).clamp(0.0, 1.0),
            roughness: (roughness as f32).clamp(0.0, 1.0),
            emissive: ColorRgb::BLACK,
            double_sided: true,
        };
        // Preserve native glTF / OBJ+MTL per-primitive materials, vertex colors, and textures
        // unless the caller explicitly overrode `base_color_hex` away from the default fallback.
        let has_explicit_color_override = !base_color_hex
            .trim()
            .eq_ignore_ascii_case(DEFAULT_FALLBACK_BASE_COLOR_HEX);
        let use_mesh_materials = !has_explicit_color_override;

        let key_rgb = parse_hex_color_rgb(key_light_color_hex);
        let rim_intensity = ((key_light_intensity * 0.45) as f32).clamp(0.0, 4.0);

        let camera = Camera3D {
            position: to_vec3(camera_position),
            target: to_vec3(camera_target),
            up: Vec3::UNIT_Y,
            fov_y_deg: (camera_fov_y_deg as f32).clamp(1.0, 175.0),
            roll_deg: camera_roll_deg as f32,
            near: 0.1,
            far: 200.0,
        };
        let lighting = LightingRig {
            ambient: AmbientLight {
                color: ColorRgb::new(0.90, 0.94, 1.0),
                intensity: (ambient_intensity as f32).clamp(0.0, 10.0),
            },
            directional_lights: vec![DirectionalLight {
                direction: to_vec3(key_light_direction),
                color: key_rgb,
                intensity: (key_light_intensity as f32).clamp(0.0, 10.0),
                enabled: true,
            }],
            point_lights: vec![PointLight {
                position: Vec3::new(-2.8, 2.2, 3.2),
                color: ColorRgb::new(0.75, 0.88, 1.0),
                intensity: rim_intensity,
                range: 14.0,
                enabled: rim_intensity > 0.0,
            }],
            environment_preset,
            environment_intensity: (environment_intensity as f32).clamp(0.0, 2.0),
            rim_light_intensity: (rim_light_intensity as f32).clamp(0.0, 2.0),
            ground_shadow_enabled,
            ground_shadow_opacity: (ground_shadow_opacity as f32).clamp(0.0, 1.0),
            ground_shadow_softness: (ground_shadow_softness as f32).clamp(0.0, 1.0),
        };

        let settings = RenderSettings {
            width: width.max(1),
            height: height.max(1),
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: if supersample == 2 { 2 } else { 1 },
        };

        let params = SingleMeshRenderParams {
            mesh,
            transform,
            material,
            use_mesh_materials,
            camera: &camera,
            lighting: &lighting,
            dof,
            settings,
            mesh_already_validated: true,
            allow_internal_parallel,
        };
        render_single_mesh_into(&params, scratch, out_pixels).map_err(|err| err.to_string())
    }

    #[allow(clippy::too_many_arguments)]
    fn render_mesh_rgba(
        mesh: &Mesh3D,
        position: [f64; 3],
        rotation_deg: [f64; 3],
        scale: [f64; 3],
        camera_position: [f64; 3],
        camera_target: [f64; 3],
        camera_fov_y_deg: f64,
        camera_roll_deg: f64,
        ambient_intensity: f64,
        key_light_direction: [f64; 3],
        key_light_intensity: f64,
        key_light_color_hex: &str,
        base_color_hex: &str,
        metallic: f64,
        roughness: f64,
        supersample: u8,
        environment_preset: StudioEnvPreset,
        environment_intensity: f64,
        rim_light_intensity: f64,
        ground_shadow_enabled: bool,
        ground_shadow_opacity: f64,
        ground_shadow_softness: f64,
        dof: DepthOfFieldConfig,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, String> {
        let w = width.max(1);
        let h = height.max(1);
        let mut out = vec![0_u8; (w as usize) * (h as usize) * 4];
        let mut scratch = RasterScratch::default();
        Self::render_mesh_rgba_into(
            mesh,
            position,
            rotation_deg,
            scale,
            camera_position,
            camera_target,
            camera_fov_y_deg,
            camera_roll_deg,
            ambient_intensity,
            key_light_direction,
            key_light_intensity,
            key_light_color_hex,
            base_color_hex,
            metallic,
            roughness,
            supersample,
            environment_preset,
            environment_intensity,
            rim_light_intensity,
            ground_shadow_enabled,
            ground_shadow_opacity,
            ground_shadow_softness,
            dof,
            w,
            h,
            true,
            &mut scratch,
            &mut out,
        )?;
        Ok(out)
    }
}

impl Model3dRasterizerPort for Scene3dRenderBridge {
    fn render_model3d_layer(
        &self,
        source_path: &str,
        spec: &Model3dLayerRenderSpec,
        width: u32,
        height: u32,
    ) -> Result<Option<DecodedLayerImage>, RenderError> {
        let Some(mesh) = self
            .load_mesh_cached(source_path)
            .map_err(RenderError::Backend)?
        else {
            return Ok(None);
        };
        let rgba8 = Self::render_mesh_rgba(
            &mesh,
            spec.position,
            spec.rotation_deg,
            spec.scale,
            spec.camera_position,
            spec.camera_target,
            spec.camera_fov_y_deg,
            spec.camera_roll_deg,
            spec.ambient_intensity,
            spec.key_light_direction,
            spec.key_light_intensity,
            &spec.key_light_color_hex,
            &spec.base_color_hex,
            spec.metallic,
            spec.roughness,
            spec.supersample,
            map_render_env_preset(spec.environment_preset),
            spec.environment_intensity,
            spec.rim_light_intensity,
            spec.ground_shadow_enabled,
            spec.ground_shadow_opacity,
            spec.ground_shadow_softness,
            DepthOfFieldConfig::default(),
            width,
            height,
        )
        .map_err(RenderError::Backend)?;
        Ok(Some(DecodedLayerImage {
            width,
            height,
            rgba8,
        }))
    }
}

impl TimelineModel3dRendererPort for Scene3dRenderBridge {
    fn render_model3d_frame_rgba(
        &self,
        source_path: &str,
        spec: &Model3dClipSpec,
        local_time_ms: f64,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, TimelineError> {
        let mesh = self
            .load_mesh_cached(source_path)
            .map_err(TimelineError::Preview)?
            .ok_or_else(|| {
                TimelineError::Preview(format!("3D model asset not found: '{source_path}'"))
            })?;
        let tr = spec.evaluate_transform_at_ms(local_time_ms);
        let cam = spec.evaluate_camera_at_ms(local_time_ms);
        let dof = build_timeline_dof_config(spec, &cam);

        Self::render_mesh_rgba(
            &mesh,
            tr.position,
            tr.rotation_deg,
            tr.scale,
            cam.position,
            cam.target,
            cam.fov_y_deg,
            cam.roll_deg,
            spec.ambient_intensity,
            spec.key_light_direction,
            spec.key_light_intensity,
            &spec.key_light_color_hex,
            &spec.base_color_hex,
            spec.metallic,
            spec.roughness,
            spec.supersample,
            map_timeline_env_preset(spec.environment_preset),
            spec.environment_intensity,
            spec.rim_light_intensity,
            spec.ground_shadow_enabled,
            spec.ground_shadow_opacity,
            spec.ground_shadow_softness,
            dof,
            width,
            height,
        )
        .map_err(TimelineError::Preview)
    }

    fn render_model3d_frame_batch_rgba_into(
        &self,
        source_path: &str,
        spec: &Model3dClipSpec,
        local_times_ms: &[f64],
        width: u32,
        height: u32,
        out_frames: &mut [Vec<u8>],
    ) -> Result<(), TimelineError> {
        let count = local_times_ms.len().min(out_frames.len());
        if count == 0 {
            return Ok(());
        }
        let mesh = self
            .load_mesh_cached(source_path)
            .map_err(TimelineError::Preview)?
            .ok_or_else(|| {
                TimelineError::Preview(format!("3D model asset not found: '{source_path}'"))
            })?;

        let w = width.max(1);
        let h = height.max(1);
        let frame_bytes = (w as usize) * (h as usize) * 4;
        for buf in &mut out_frames[..count] {
            if buf.len() != frame_bytes {
                buf.resize(frame_bytes, 0);
            }
        }

        if count == 1 {
            let t_ms = local_times_ms[0];
            let tr = spec.evaluate_transform_at_ms(t_ms);
            let cam = spec.evaluate_camera_at_ms(t_ms);
            let dof = build_timeline_dof_config(spec, &cam);
            let mut scratch = RasterScratch::default();
            return Self::render_mesh_rgba_into(
                &mesh,
                tr.position,
                tr.rotation_deg,
                tr.scale,
                cam.position,
                cam.target,
                cam.fov_y_deg,
                cam.roll_deg,
                spec.ambient_intensity,
                spec.key_light_direction,
                spec.key_light_intensity,
                &spec.key_light_color_hex,
                &spec.base_color_hex,
                spec.metallic,
                spec.roughness,
                spec.supersample,
                map_timeline_env_preset(spec.environment_preset),
                spec.environment_intensity,
                spec.rim_light_intensity,
                spec.ground_shadow_enabled,
                spec.ground_shadow_opacity,
                spec.ground_shadow_softness,
                dof,
                w,
                h,
                true,
                &mut scratch,
                &mut out_frames[0],
            )
            .map_err(TimelineError::Preview);
        }

        let max_threads = thread::available_parallelism()
            .map(|n| n.get().min(MAX_BATCH_PARALLEL_WORKERS))
            .unwrap_or(1);
        let desired_total = max_threads.min(count);
        let permit = BatchWorkerPermit::acquire(desired_total.saturating_sub(1), max_threads);
        let workers = 1 + permit.extra_workers;
        let chunk_size = count.div_ceil(workers);
        let mesh_ref = mesh.as_ref();

        let mut first_err: Option<String> = None;
        thread::scope(|scope| {
            let mut handles = Vec::with_capacity(workers);
            let mut times_rest = &local_times_ms[..count];
            let mut frames_rest = &mut out_frames[..count];

            while !times_rest.is_empty() {
                let take = chunk_size.min(times_rest.len());
                let (t_chunk, t_next) = times_rest.split_at(take);
                let (f_chunk, f_next) = frames_rest.split_at_mut(take);
                times_rest = t_next;
                frames_rest = f_next;

                handles.push(scope.spawn(move || -> Result<(), String> {
                    let mut scratch = RasterScratch::default();
                    for (&t_ms, dst) in t_chunk.iter().zip(f_chunk.iter_mut()) {
                        let tr = spec.evaluate_transform_at_ms(t_ms);
                        let cam = spec.evaluate_camera_at_ms(t_ms);
                        let dof = build_timeline_dof_config(spec, &cam);
                        Self::render_mesh_rgba_into(
                            mesh_ref,
                            tr.position,
                            tr.rotation_deg,
                            tr.scale,
                            cam.position,
                            cam.target,
                            cam.fov_y_deg,
                            cam.roll_deg,
                            spec.ambient_intensity,
                            spec.key_light_direction,
                            spec.key_light_intensity,
                            &spec.key_light_color_hex,
                            &spec.base_color_hex,
                            spec.metallic,
                            spec.roughness,
                            spec.supersample,
                            map_timeline_env_preset(spec.environment_preset),
                            spec.environment_intensity,
                            spec.rim_light_intensity,
                            spec.ground_shadow_enabled,
                            spec.ground_shadow_opacity,
                            spec.ground_shadow_softness,
                            dof,
                            w,
                            h,
                            false,
                            &mut scratch,
                            dst,
                        )?;
                    }
                    Ok(())
                }));
            }

            for handle in handles {
                match handle.join() {
                    Ok(Ok(())) => {}
                    Ok(Err(err)) => {
                        if first_err.is_none() {
                            first_err = Some(err);
                        }
                    }
                    Err(_) => {
                        if first_err.is_none() {
                            first_err = Some("3D model parallel batch worker panicked".to_string());
                        }
                    }
                }
            }
        });

        drop(permit);
        if let Some(err) = first_err {
            return Err(TimelineError::Preview(err));
        }
        Ok(())
    }
}

/// Media probe wrapper that validates `.glb`/`.gltf`/`.obj`/`.stl` geometry through the real `scene3d`
/// parser and renders real 3D thumbnails, delegating all other formats to `HostMediaProbeAdapter`.
pub struct Scene3dAwareMediaProbe {
    inner: HostMediaProbeAdapter,
    bridge: Arc<Scene3dRenderBridge>,
}

fn is_supported_model3d_path(path: &str) -> bool {
    let lower = path.trim().to_ascii_lowercase();
    lower.ends_with(".glb")
        || lower.ends_with(".gltf")
        || lower.ends_with(".obj")
        || lower.ends_with(".stl")
}

impl Scene3dAwareMediaProbe {
    pub fn new(bridge: Arc<Scene3dRenderBridge>) -> Self {
        Self {
            inner: HostMediaProbeAdapter,
            bridge,
        }
    }
}

impl MediaProbePort for Scene3dAwareMediaProbe {
    fn probe_media(&self, path: &str) -> Result<ProbedMediaMetadata, ProjectError> {
        if is_supported_model3d_path(path) {
            let target = Path::new(path);
            let meta = fs::metadata(target).map_err(|err| {
                ProjectError::MediaProbe(format!("3D model file not accessible '{path}': {err}"))
            })?;
            if !meta.is_file() {
                return Err(ProjectError::MediaProbe(format!(
                    "3D model path is not a regular file: '{path}'"
                )));
            }
            let _mesh = self
                .bridge
                .load_mesh_cached(path)
                .map_err(ProjectError::MediaProbe)?
                .ok_or_else(|| {
                    ProjectError::MediaProbe(format!("3D model file not found: '{path}'"))
                })?;
            let name = target
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| !n.trim().is_empty())
                .unwrap_or("model.glb")
                .to_string();
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Model3d,
                width: None,
                height: None,
                duration_ms: Some(DEFAULT_MODEL3D_DURATION_MS),
                fps: None,
                waveform_peaks: Vec::new(),
                file_size_bytes: meta.len(),
                has_alpha: None,
            });
        }
        self.inner.probe_media(path)
    }

    fn render_thumbnail_png(
        &self,
        path: &str,
        max_width: u32,
        max_height: u32,
    ) -> Result<Vec<u8>, ProjectError> {
        if is_supported_model3d_path(path) {
            let w = max_width.clamp(32, 320);
            let h = max_height.clamp(32, 320);
            let spec = Model3dLayerRenderSpec {
                rotation_deg: [15.0, 35.0, 0.0],
                ..Model3dLayerRenderSpec::default()
            };
            let decoded = self
                .bridge
                .render_model3d_layer(path, &spec, w, h)
                .map_err(|err| ProjectError::MediaProbe(err.to_string()))?
                .ok_or_else(|| {
                    ProjectError::MediaProbe(format!(
                        "3D model file not found for thumbnail: '{path}'"
                    ))
                })?;
            let rgba = RgbaImage::from_raw(decoded.width, decoded.height, decoded.rgba8)
                .ok_or_else(|| {
                    ProjectError::MediaProbe("Invalid 3D thumbnail RGBA buffer".to_string())
                })?;
            let mut cursor = Cursor::new(Vec::new());
            rgba.write_to(&mut cursor, ImageFormat::Png)
                .map_err(|err| {
                    ProjectError::MediaProbe(format!("Failed to encode 3D thumbnail PNG: {err}"))
                })?;
            return Ok(cursor.into_inner());
        }
        self.inner.render_thumbnail_png(path, max_width, max_height)
    }
}

fn build_timeline_dof_config(
    spec: &Model3dClipSpec,
    camera: &crate::features::timeline::domain::EvaluatedModel3dCamera,
) -> DepthOfFieldConfig {
    DepthOfFieldConfig {
        enabled: spec.dof_enabled,
        focus_distance: spec.resolve_dof_focus_distance(camera) as f32,
        focus_range: (spec.dof_focus_range as f32).clamp(0.05, 200.0),
        blur_radius: (spec.dof_blur_radius as f32).clamp(0.0, 24.0),
        auto_focus_subject: spec.dof_auto_focus_subject,
    }
}

fn map_render_env_preset(preset: Model3dRenderEnvPreset) -> StudioEnvPreset {
    match preset {
        Model3dRenderEnvPreset::None => StudioEnvPreset::None,
        Model3dRenderEnvPreset::StudioSoftbox => StudioEnvPreset::StudioSoftbox,
        Model3dRenderEnvPreset::WarmSunset => StudioEnvPreset::WarmSunset,
        Model3dRenderEnvPreset::CyberNeon => StudioEnvPreset::CyberNeon,
        Model3dRenderEnvPreset::NaturalDaylight => StudioEnvPreset::NaturalDaylight,
    }
}

fn map_timeline_env_preset(preset: Model3dEnvironmentPreset) -> StudioEnvPreset {
    match preset {
        Model3dEnvironmentPreset::None => StudioEnvPreset::None,
        Model3dEnvironmentPreset::StudioSoftbox => StudioEnvPreset::StudioSoftbox,
        Model3dEnvironmentPreset::WarmSunset => StudioEnvPreset::WarmSunset,
        Model3dEnvironmentPreset::CyberNeon => StudioEnvPreset::CyberNeon,
        Model3dEnvironmentPreset::NaturalDaylight => StudioEnvPreset::NaturalDaylight,
    }
}

fn to_vec3(v: [f64; 3]) -> Vec3 {
    Vec3::new(v[0] as f32, v[1] as f32, v[2] as f32)
}

fn parse_hex_color_rgb(raw: &str) -> ColorRgb {
    let rgba = parse_hex_color_rgba(raw);
    ColorRgb::new(rgba.r, rgba.g, rgba.b)
}

fn parse_hex_color_rgba(raw: &str) -> ColorRgba {
    let hex = raw.trim().trim_start_matches('#');
    if hex.is_ascii() && (hex.len() == 6 || hex.len() == 8) {
        let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(219);
        let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(230);
        let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(245);
        let a = if hex.len() == 8 {
            u8::from_str_radix(&hex[6..8], 16).unwrap_or(255)
        } else {
            255
        };
        return ColorRgba::new(
            f32::from(r) / 255.0,
            f32::from(g) / 255.0,
            f32::from(b) / 255.0,
            f32::from(a) / 255.0,
        );
    }
    ColorRgba::new(0.86, 0.90, 0.96, 1.0)
}
