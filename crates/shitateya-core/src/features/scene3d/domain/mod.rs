pub mod animation;
pub mod dof;
pub mod math;
pub mod mesh;
pub mod parsers;
pub mod postprocess_ibl;
pub mod rasterizer;
pub mod scene;
pub mod shadow_map;
pub mod studio_lighting;

pub use animation::{
    evaluate_camera_at_time, evaluate_easing, evaluate_transform_at_time, Camera3D, CameraKeyframe,
    EasingKind, Transform3D, TransformKeyframe,
};
pub use dof::{
    apply_depth_of_field_rgba, compute_coc_px, ndc_z_to_camera_distance, DepthOfFieldConfig,
};
pub use math::{
    float_to_u8, linear_to_srgb, srgb_to_linear, transform_normal, ColorRgb, ColorRgba, Mat4, Vec2,
    Vec3, Vec4,
};
pub use mesh::{
    create_cube_mesh, create_cylinder_mesh, create_extruded_text_mesh, create_plane_mesh,
    create_primitive_mesh, create_sphere_mesh, create_torus_mesh, height_map_to_normal_map,
    is_grayscale_texture, AlphaMode3D, Mesh3D, MeshMaterial3D, MeshTexture3D, NormalMapBinding3D,
    PrimitiveKind, Text3DConfig, Vertex3D, MAX_NORMAL_MAP_SCALE,
};
pub use parsers::{
    extract_mtl_map_kd_paths, extract_mtl_normal_map_paths, extract_obj_mtllibs,
    parse_ascii_stl_str, parse_binary_stl_bytes, parse_glb_bytes,
    parse_glb_bytes_with_texture_decoder, parse_gltf_bytes, parse_gltf_bytes_with_resolvers,
    parse_mtl_str, parse_mtl_str_with_textures, parse_mtl_str_with_textures_and_normals,
    parse_obj_bytes, parse_obj_bytes_with_materials, parse_obj_str, parse_obj_str_with_materials,
    parse_obj_str_with_materials_and_textures, parse_obj_str_with_materials_textures_and_normals,
    parse_stl_bytes,
};
pub use postprocess_ibl::{
    apply_hdr_postprocess, compute_ssao_buffer, evaluate_ibl_pbr,
    evaluate_ibl_pbr_uniform_radiance, sample_ibl_environment, CustomDirectionalLobe,
    HdrPostprocessConfig, HdrPostprocessOutput, IblConfig, IblSurfaceParams, PostprocessReport,
    SsaoConfig, StudioIblPreset, ToneMapMode, MAX_IBL_CUSTOM_LOBES, MAX_POSTPROCESS_PIXELS,
};
pub use rasterizer::{
    composite_rgba_over, render_scene_frame, render_scene_frame_with_scratch,
    render_scene_over_background, render_single_mesh_into, RasterScratch, RgbaImageBuffer,
    SingleMeshRenderParams,
};
pub use scene::{
    validate_camera, AlphaMode, AmbientLight, BackgroundMode, DirectionalLight, LightingRig,
    Material3D, PointLight, RenderSettings, Scene3D, Scene3DError, SceneObject3D,
    MAX_RENDER_DIMENSION,
};
pub use shadow_map::{
    PreparedShadowMap, ShadowMapConfig, DEFAULT_PCF_RADIUS, DEFAULT_SHADOW_MAP_RESOLUTION,
    MAX_PCF_RADIUS, MAX_SHADOW_MAP_RESOLUTION, MIN_SHADOW_MAP_RESOLUTION,
};
pub use studio_lighting::{
    evaluate_studio_rim_and_fill, sample_studio_environment, sample_studio_environment_irradiance,
    ObjectShadowFootprint, PreparedGroundShadow, StudioEnvPreset,
};
