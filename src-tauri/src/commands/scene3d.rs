use serde::{Deserialize, Serialize};
use shitateya_core::features::scene3d::adapters::{
    FfmpegScene3DVideoAdapter, FsScene3DAssetAdapter,
};
use shitateya_core::features::scene3d::application::flows::{
    ExportVideoOutcome, RenderFrameOutcome, Scene3DFlows,
};
use shitateya_core::features::scene3d::application::ports::VideoExportFormat;
use shitateya_core::features::scene3d::domain::{
    AlphaMode, BackgroundMode, RenderSettings, Scene3D, Scene3DError, Vec3,
};
use specta::Type;

use crate::commands::run_blocking;
use crate::contracts::AppError;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InspectScene3DMeshFileInput {
    pub path: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Vec3Dto {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Scene3DBoundingBoxDto {
    pub min: Vec3Dto,
    pub max: Vec3Dto,
    pub size: Vec3Dto,
    pub center: Vec3Dto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Scene3DMeshInfoDto {
    pub name: String,
    pub path: String,
    pub vertex_count: u32,
    pub triangle_count: u32,
    pub bounding_box: Option<Scene3DBoundingBoxDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenderScene3DFramePngInput {
    pub scene_json: String,
    pub time_secs: f64,
    pub output_path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub supersample: Option<u32>,
    pub background_image_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenderScene3DFramePngResultDto {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub opaque_pixels: u32,
    pub time_secs: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum Scene3DVideoFormatDto {
    Mp4H264,
    WebmVp9Alpha,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportScene3DAnimationVideoInput {
    pub scene_json: String,
    pub start_secs: Option<f64>,
    pub duration_secs: f64,
    pub fps: u32,
    pub output_path: String,
    pub format: Option<Scene3DVideoFormatDto>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub supersample: Option<u32>,
    pub background_image_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportScene3DAnimationVideoResultDto {
    pub output_path: String,
    pub frame_count: u32,
    pub fps: u32,
    pub duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub format: Scene3DVideoFormatDto,
}

#[tauri::command]
#[specta::specta]
pub async fn inspect_scene3d_mesh_file(
    input: InspectScene3DMeshFileInput,
) -> Result<Scene3DMeshInfoDto, AppError> {
    run_blocking(move || {
        let assets = FsScene3DAssetAdapter;
        let video = FfmpegScene3DVideoAdapter;
        let flows = Scene3DFlows::new(&assets, &video);

        let mesh = flows
            .load_mesh_from_file(&input.path)
            .map_err(map_scene3d_error)?;
        mesh.validate().map_err(map_scene3d_error)?;

        let bounding_box = mesh.bounds().map(|(min_p, max_p)| {
            let size = max_p - min_p;
            let center = (min_p + max_p) * 0.5;
            Scene3DBoundingBoxDto {
                min: to_vec3_dto(min_p),
                max: to_vec3_dto(max_p),
                size: to_vec3_dto(size),
                center: to_vec3_dto(center),
            }
        });

        Ok(Scene3DMeshInfoDto {
            name: mesh.name.clone(),
            path: input.path,
            vertex_count: u32::try_from(mesh.vertices.len()).unwrap_or(u32::MAX),
            triangle_count: u32::try_from(mesh.triangle_count()).unwrap_or(u32::MAX),
            bounding_box,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn render_scene3d_frame_png(
    input: RenderScene3DFramePngInput,
) -> Result<RenderScene3DFramePngResultDto, AppError> {
    run_blocking(move || {
        if !input.time_secs.is_finite() || input.time_secs < 0.0 {
            return Err(AppError::InvalidInput(format!(
                "time_secs ({}) must be finite and >= 0",
                input.time_secs
            )));
        }
        let scene = parse_scene3d_json(&input.scene_json)?;
        let settings = build_render_settings(input.width, input.height, input.supersample)?;

        let assets = FsScene3DAssetAdapter;
        let video = FfmpegScene3DVideoAdapter;
        let flows = Scene3DFlows::new(&assets, &video);

        let bg_path = input
            .background_image_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let outcome = if let Some(background_path) = bg_path {
            flows
                .render_frame_over_image_file(
                    &scene,
                    input.time_secs,
                    background_path,
                    &input.output_path,
                    settings.supersample,
                )
                .map_err(map_scene3d_error)?
        } else {
            flows
                .render_frame_to_png(&scene, input.time_secs, &settings, &input.output_path)
                .map_err(map_scene3d_error)?
        };

        Ok(to_render_frame_result_dto(outcome))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn export_scene3d_animation_video(
    input: ExportScene3DAnimationVideoInput,
) -> Result<ExportScene3DAnimationVideoResultDto, AppError> {
    run_blocking(move || {
        let scene = parse_scene3d_json(&input.scene_json)?;
        let settings = build_render_settings(input.width, input.height, input.supersample)?;
        let start_secs = input.start_secs.unwrap_or(0.0);
        let format = resolve_video_format(input.format, &input.output_path);

        let bg_path = input
            .background_image_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let assets = FsScene3DAssetAdapter;
        let video = FfmpegScene3DVideoAdapter;
        let flows = Scene3DFlows::new(&assets, &video);

        let outcome = flows
            .export_animation_video(
                &scene,
                start_secs,
                input.duration_secs,
                input.fps,
                &settings,
                &input.output_path,
                format,
                bg_path,
            )
            .map_err(map_scene3d_error)?;

        Ok(to_export_video_result_dto(outcome))
    })
    .await
}

fn parse_scene3d_json(raw_json: &str) -> Result<Scene3D, AppError> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "scene_json must not be empty".to_string(),
        ));
    }
    serde_json::from_str::<Scene3D>(trimmed)
        .map_err(|err| AppError::InvalidInput(format!("Invalid 3D scene JSON: {err}")))
}

fn build_render_settings(
    width: Option<u32>,
    height: Option<u32>,
    supersample: Option<u32>,
) -> Result<RenderSettings, AppError> {
    let defaults = RenderSettings::default();
    let ss = match supersample {
        Some(1) | None => 1u8,
        Some(2) => 2u8,
        Some(other) => {
            return Err(AppError::InvalidInput(format!(
                "supersample ({other}) must be 1 or 2"
            )));
        }
    };
    let settings = RenderSettings {
        width: width.unwrap_or(defaults.width),
        height: height.unwrap_or(defaults.height),
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: ss,
    };
    settings.validate().map_err(map_scene3d_error)?;
    Ok(settings)
}

fn resolve_video_format(
    explicit: Option<Scene3DVideoFormatDto>,
    output_path: &str,
) -> VideoExportFormat {
    match explicit {
        Some(Scene3DVideoFormatDto::Mp4H264) => VideoExportFormat::Mp4H264,
        Some(Scene3DVideoFormatDto::WebmVp9Alpha) => VideoExportFormat::WebmVp9Alpha,
        None => {
            if output_path.trim().to_ascii_lowercase().ends_with(".webm") {
                VideoExportFormat::WebmVp9Alpha
            } else {
                VideoExportFormat::Mp4H264
            }
        }
    }
}

fn to_video_format_dto(format: VideoExportFormat) -> Scene3DVideoFormatDto {
    match format {
        VideoExportFormat::Mp4H264 => Scene3DVideoFormatDto::Mp4H264,
        VideoExportFormat::WebmVp9Alpha => Scene3DVideoFormatDto::WebmVp9Alpha,
    }
}

fn to_vec3_dto(v: Vec3) -> Vec3Dto {
    Vec3Dto {
        x: f64::from(v.x),
        y: f64::from(v.y),
        z: f64::from(v.z),
    }
}

fn to_render_frame_result_dto(outcome: RenderFrameOutcome) -> RenderScene3DFramePngResultDto {
    RenderScene3DFramePngResultDto {
        output_path: outcome.output_path,
        width: outcome.width,
        height: outcome.height,
        opaque_pixels: u32::try_from(outcome.opaque_pixels).unwrap_or(u32::MAX),
        time_secs: outcome.time_sec,
    }
}

fn to_export_video_result_dto(outcome: ExportVideoOutcome) -> ExportScene3DAnimationVideoResultDto {
    ExportScene3DAnimationVideoResultDto {
        output_path: outcome.output_path,
        frame_count: outcome.frame_count,
        fps: outcome.fps,
        duration_secs: outcome.duration_sec,
        width: outcome.width,
        height: outcome.height,
        format: to_video_format_dto(outcome.format),
    }
}

fn map_scene3d_error(err: Scene3DError) -> AppError {
    match err {
        Scene3DError::InvalidConfig(msg) | Scene3DError::ParseError(msg) => {
            AppError::InvalidInput(msg)
        }
        Scene3DError::AssetNotFound(msg) => AppError::NotFound(msg),
        Scene3DError::RenderError(msg) => AppError::RenderError(msg),
        Scene3DError::ExportError(msg) => AppError::ExportError(msg),
        Scene3DError::EngineUnavailable(msg) => AppError::IoError(msg),
    }
}
