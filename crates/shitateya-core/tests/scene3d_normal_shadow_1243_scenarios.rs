//! Quantitative end-to-end scenario tests for Issue #1243:
//!
//! - S1: glTF 2.0 tangent-space normal mapping (linear decode, signed slope direction,
//!   normal_scale 0/1/2.5, TANGENT present vs auto-computed, mirrored w=-1, rotated/non-uniform
//!   scale, ss=1 & ss=2, mixed MASK/BLEND strip, use_mesh_materials=false, single-mesh entry,
//!   and legacy bit-exact parity).
//! - S2: Primary directional light soft PCF shadow mapping (ground_shadow_enabled=false isolation,
//!   occlusion vs lit preservation, light direction reversal, grounded contact without
//!   peter-panning, rear-object projection, stepped self-shadow without acne, PCF radius 0 vs 2
//!   penumbra & core preservation, strength 0 vs 0.8, unattenuated ambient/emissive/point/IBL/rim,
//!   cast_shadows/receive_shadows toggles, ALPHA_MODE_MASK cutout shadow, ss=1 & ss=2,
//!   normal+shadow combination, disabled/zero primary light, legacy bit-exact parity).
//! - S3: Security & boundary guards (out-of-bounds normalTexture.index, NaN/Inf/negative/excess
//!   normal_scale, degenerate normal values (0,0,0)/(128,128,128), invalid MeshTexture3D,
//!   shadow config bounds, degenerate UVs / zero-area triangles, empty/hidden/zero-dir/behind-
//!   camera/extreme-AABB scenes, exact same-platform determinism across scratch reuse and
//!   parallel vs sequential).
//! - S4: Wavefront OBJ/MTL `norm` / grayscale `map_Bump` / `-bm` / multi-MTL tex_offset remapping.

use std::collections::BTreeMap;

use serde_json::json;
use shitateya_core::features::scene3d::application::flows::Scene3DFlows;
use shitateya_core::features::scene3d::application::ports::{
    Scene3DAssetPort, Scene3DVideoExportPort, VideoEncodeRequest,
};
use shitateya_core::features::scene3d::domain::{
    create_cube_mesh, create_plane_mesh, parse_glb_bytes, parse_glb_bytes_with_texture_decoder,
    parse_obj_str_with_materials_textures_and_normals, render_scene_frame,
    render_scene_frame_with_scratch, render_single_mesh_into, AlphaMode, AlphaMode3D, AmbientLight,
    BackgroundMode, Camera3D, ColorRgb, ColorRgba, DepthOfFieldConfig, DirectionalLight,
    LightingRig, Material3D, Mesh3D, MeshMaterial3D, MeshTexture3D, NormalMapBinding3D, PointLight,
    RasterScratch, RenderSettings, RgbaImageBuffer, Scene3D, Scene3DError, SceneObject3D,
    ShadowMapConfig, StudioEnvPreset, Transform3D, Vec2, Vec3, Vertex3D,
};

fn build_glb(json_str: &str, bin: &[u8]) -> Vec<u8> {
    let mut json_bytes = json_str.as_bytes().to_vec();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin.to_vec();
    while !bin_bytes.len().is_multiple_of(4) {
        bin_bytes.push(0);
    }
    let total_len = 12 + 8 + json_bytes.len() + 8 + bin_bytes.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2_u32.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    out.extend_from_slice(&bin_bytes);
    out
}

fn push_f32s(bin: &mut Vec<u8>, vals: &[f32]) -> (usize, usize) {
    let offset = bin.len();
    for v in vals {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    (offset, vals.len() * 4)
}

fn push_u16s(bin: &mut Vec<u8>, vals: &[u16]) -> (usize, usize) {
    let offset = bin.len();
    for v in vals {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    (offset, vals.len() * 2)
}

fn make_raw_texture_tag(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + rgba.len());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(rgba);
    out
}

fn decode_raw_texture_tag(bytes: &[u8]) -> Option<MeshTexture3D> {
    if bytes.len() < 8 {
        return None;
    }
    let w = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let h = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let expected = (w as usize).checked_mul(h as usize)?.checked_mul(4)?;
    if bytes.len() - 8 != expected {
        return None;
    }
    Some(MeshTexture3D {
        width: w,
        height: h,
        pixels: bytes[8..].to_vec(),
    })
}

/// Builds a front-facing quad (`+Z` normal) GLB with optional `normalTexture`, `scale`,
/// and optional `TANGENT` (`VEC4`).
fn build_normal_quad_glb(
    include_tangent: bool,
    tangent_w: f32,
    normal_scale: Option<f32>,
    normal_tex_bytes: Option<&[u8]>,
    override_normal_index: Option<usize>,
) -> Vec<u8> {
    let mut bin = Vec::new();
    let positions: [f32; 12] = [
        -1.0, -1.0, 0.0, // 0
        1.0, -1.0, 0.0, // 1
        1.0, 1.0, 0.0, // 2
        -1.0, 1.0, 0.0, // 3
    ];
    let normals: [f32; 12] = [
        0.0, 0.0, 1.0, //
        0.0, 0.0, 1.0, //
        0.0, 0.0, 1.0, //
        0.0, 0.0, 1.0, //
    ];
    let tangents: [f32; 16] = [
        1.0, 0.0, 0.0, tangent_w, //
        1.0, 0.0, 0.0, tangent_w, //
        1.0, 0.0, 0.0, tangent_w, //
        1.0, 0.0, 0.0, tangent_w, //
    ];
    let uvs: [f32; 8] = [
        0.0, 1.0, //
        1.0, 1.0, //
        1.0, 0.0, //
        0.0, 0.0, //
    ];
    let indices: [u16; 6] = [0, 1, 2, 0, 2, 3];

    let (pos_off, pos_len) = push_f32s(&mut bin, &positions);
    let (norm_off, norm_len) = push_f32s(&mut bin, &normals);
    let (uv_off, uv_len) = push_f32s(&mut bin, &uvs);
    let (idx_off, idx_len) = push_u16s(&mut bin, &indices);

    let mut buffer_views = vec![
        json!({"buffer": 0, "byteOffset": pos_off, "byteLength": pos_len}),
        json!({"buffer": 0, "byteOffset": norm_off, "byteLength": norm_len}),
        json!({"buffer": 0, "byteOffset": uv_off, "byteLength": uv_len}),
        json!({"buffer": 0, "byteOffset": idx_off, "byteLength": idx_len}),
    ];
    let mut accessors = vec![
        json!({"bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3"}),
        json!({"bufferView": 1, "componentType": 5126, "count": 4, "type": "VEC3"}),
        json!({"bufferView": 2, "componentType": 5126, "count": 4, "type": "VEC2"}),
        json!({"bufferView": 3, "componentType": 5123, "count": 6, "type": "SCALAR"}),
    ];

    let mut attributes = json!({
        "POSITION": 0,
        "NORMAL": 1,
        "TEXCOORD_0": 2,
    });
    if include_tangent {
        let (tan_off, tan_len) = push_f32s(&mut bin, &tangents);
        let bv_idx = buffer_views.len();
        let acc_idx = accessors.len();
        buffer_views.push(json!({"buffer": 0, "byteOffset": tan_off, "byteLength": tan_len}));
        accessors
            .push(json!({"bufferView": bv_idx, "componentType": 5126, "count": 4, "type": "VEC4"}));
        attributes["TANGENT"] = json!(acc_idx);
    }

    let mut images = Vec::new();
    let mut textures = Vec::new();
    let mut material = json!({
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.75, 0.75, 0.75, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.75
        },
        "doubleSided": true
    });

    if let Some(img_bytes) = normal_tex_bytes {
        let img_off = bin.len();
        bin.extend_from_slice(img_bytes);
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let bv_idx = buffer_views.len();
        buffer_views
            .push(json!({"buffer": 0, "byteOffset": img_off, "byteLength": img_bytes.len()}));
        images.push(json!({"bufferView": bv_idx, "mimeType": "application/octet-stream"}));
        textures.push(json!({"source": 0}));
    }

    if let Some(tex_idx) = override_normal_index.or_else(|| normal_tex_bytes.map(|_| 0)) {
        let mut nt = json!({"index": tex_idx});
        if let Some(s) = normal_scale {
            nt["scale"] = json!(s);
        }
        material["normalTexture"] = nt;
    }

    let doc = json!({
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": bin.len()}],
        "bufferViews": buffer_views,
        "accessors": accessors,
        "images": images,
        "textures": textures,
        "materials": [material],
        "meshes": [{
            "name": "NormalQuad",
            "primitives": [{
                "attributes": attributes,
                "indices": 3,
                "material": 0
            }]
        }],
        "nodes": [{"mesh": 0}],
        "scenes": [{"nodes": [0]}],
        "scene": 0
    });

    build_glb(&doc.to_string(), &bin)
}

fn dir_only_lighting(dir: Vec3) -> LightingRig {
    LightingRig {
        ambient: AmbientLight {
            color: ColorRgb::WHITE,
            intensity: 0.12,
        },
        directional_lights: vec![DirectionalLight {
            direction: dir,
            color: ColorRgb::WHITE,
            intensity: 1.4,
            enabled: true,
        }],
        point_lights: Vec::new(),
        environment_preset: StudioEnvPreset::None,
        environment_intensity: 0.0,
        rim_light_intensity: 0.0,
        ground_shadow_enabled: false,
        ground_shadow_opacity: 0.0,
        ground_shadow_softness: 0.0,
    }
}

fn solid_normal_texture(r: u8, g: u8, b: u8) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(16 * 16 * 4);
    for _ in 0..(16 * 16) {
        rgba.extend_from_slice(&[r, g, b, 255]);
    }
    make_raw_texture_tag(16, 16, &rgba)
}

/// Split tangent-space normal map: left half tilts toward `-X`, right half tilts toward `+X`.
fn split_x_normal_texture() -> Vec<u8> {
    let w = 32_usize;
    let h = 32_usize;
    let mut rgba = Vec::with_capacity(w * h * 4);
    for _y in 0..h {
        for x in 0..w {
            let nx = if x < w / 2 { -0.45_f32 } else { 0.45_f32 };
            let ny = 0.0_f32;
            let nz = (1.0 - nx * nx - ny * ny).sqrt();
            rgba.push(((nx * 0.5 + 0.5) * 255.0).round() as u8);
            rgba.push(((ny * 0.5 + 0.5) * 255.0).round() as u8);
            rgba.push(((nz * 0.5 + 0.5) * 255.0).round() as u8);
            rgba.push(255);
        }
    }
    make_raw_texture_tag(w as u32, h as u32, &rgba)
}

/// Split tangent-space normal map: top half tilts toward `+Y`, bottom half tilts toward `-Y`.
fn split_y_normal_texture() -> Vec<u8> {
    let w = 32_usize;
    let h = 32_usize;
    let mut rgba = Vec::with_capacity(w * h * 4);
    for y in 0..h {
        for _x in 0..w {
            let nx = 0.0_f32;
            let ny = if y < h / 2 { 0.45_f32 } else { -0.45_f32 };
            let nz = (1.0 - ny * ny).sqrt();
            rgba.push(((nx * 0.5 + 0.5) * 255.0).round() as u8);
            rgba.push(((ny * 0.5 + 0.5) * 255.0).round() as u8);
            rgba.push(((nz * 0.5 + 0.5) * 255.0).round() as u8);
            rgba.push(255);
        }
    }
    make_raw_texture_tag(w as u32, h as u32, &rgba)
}

fn luma_of_px(px: [u8; 4]) -> f64 {
    0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2])
}

fn region_mean_luma(buf: &RgbaImageBuffer, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let mut sum = 0.0_f64;
    let mut count = 0_usize;
    for y in y0..y1 {
        for x in x0..x1 {
            sum += luma_of_px(buf.pixel(x, y));
            count += 1;
        }
    }
    assert!(count > 0, "empty region");
    sum / count as f64
}

fn region_luma_stddev(buf: &RgbaImageBuffer, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let mean = region_mean_luma(buf, x0, y0, x1, y1);
    let mut var = 0.0_f64;
    let mut count = 0_usize;
    for y in y0..y1 {
        for x in x0..x1 {
            let d = luma_of_px(buf.pixel(x, y)) - mean;
            var += d * d;
            count += 1;
        }
    }
    (var / count as f64).sqrt()
}

fn max_channel_diff(a: &RgbaImageBuffer, b: &RgbaImageBuffer) -> u8 {
    assert_eq!(a.width, b.width);
    assert_eq!(a.height, b.height);
    a.pixels
        .iter()
        .zip(b.pixels.iter())
        .map(|(x, y)| x.abs_diff(*y))
        .max()
        .unwrap_or(0)
}

fn front_camera() -> Camera3D {
    Camera3D {
        position: Vec3::new(0.0, 0.0, 3.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    }
}

fn solid_bg_settings(w: u32, h: u32, ss: u8) -> RenderSettings {
    RenderSettings {
        width: w,
        height: h,
        background: BackgroundMode::Solid {
            color: ColorRgba::new(0.1, 0.1, 0.12, 1.0),
        },
        alpha_mode: AlphaMode::Straight,
        supersample: ss,
    }
}

// ===========================================================================
// S1: Tangent-space normal mapping (linear decode, sign, scale, TANGENT, SS)
// ===========================================================================

#[test]
fn s1_flat_normal_matches_unmapped_and_catches_srgb_misdecode() {
    let flat_tex = solid_normal_texture(128, 128, 255);
    let glb_unmapped = build_normal_quad_glb(true, 1.0, None, None, None);
    let glb_flat = build_normal_quad_glb(true, 1.0, Some(1.0), Some(&flat_tex), None);
    let glb_zero = build_normal_quad_glb(true, 1.0, Some(0.0), Some(&flat_tex), None);

    let mesh_unmapped = parse_glb_bytes(&glb_unmapped, "unmapped").expect("unmapped parse");
    let mesh_flat = parse_glb_bytes_with_texture_decoder(&glb_flat, "flat", decode_raw_texture_tag)
        .expect("flat parse");
    let mesh_zero = parse_glb_bytes_with_texture_decoder(&glb_zero, "zero", decode_raw_texture_tag)
        .expect("zero parse");

    let light = dir_only_lighting(Vec3::new(-0.6, 0.0, -0.8));
    let settings = solid_bg_settings(128, 128, 1);

    let render_mesh = |m: Mesh3D| {
        let mut scene = Scene3D::new();
        scene.camera = front_camera();
        scene.lighting = light.clone();
        scene.add_object(SceneObject3D::new("q", "q", m));
        render_scene_frame(&scene, 0.0, &settings).expect("render")
    };

    let img_unmapped = render_mesh(mesh_unmapped);
    let img_flat = render_mesh(mesh_flat);
    let img_zero = render_mesh(mesh_zero);

    assert!(
        max_channel_diff(&img_unmapped, &img_flat) <= 1,
        "flat normal (128,128,255) must match unmapped (max_diff={}); sRGB mis-decode would shift it strongly",
        max_channel_diff(&img_unmapped, &img_flat)
    );
    assert_eq!(
        img_unmapped.pixels, img_zero.pixels,
        "normal_scale = 0.0 must be bit-identical to unmapped on same platform"
    );
}

#[test]
fn s1_signed_direction_scale_monotonicity_tangent_and_supersample() {
    let split_x = split_x_normal_texture();
    // Light ray travels toward (-X, 0, -Z) so the light SOURCE is at (+X, 0, +Z).
    // Right half of the quad tilts toward +X (facing the light) -> MUST be brighter!
    // Left half tilts toward -X (away from light) -> MUST be darker!
    let light = dir_only_lighting(Vec3::new(-0.7, 0.0, -0.7));

    for ss in [1_u8, 2_u8] {
        let settings = solid_bg_settings(160, 160, ss);
        let mut diffs = Vec::new();
        let mut stddevs = Vec::new();
        for scale in [0.0_f32, 1.0_f32, 2.5_f32] {
            let glb = build_normal_quad_glb(true, 1.0, Some(scale), Some(&split_x), None);
            let mesh =
                parse_glb_bytes_with_texture_decoder(&glb, "split_x", decode_raw_texture_tag)
                    .expect("parse");
            let mut scene = Scene3D::new();
            scene.camera = front_camera();
            scene.lighting = light.clone();
            scene.add_object(SceneObject3D::new("q", "q", mesh));
            let img = render_scene_frame(&scene, 0.0, &settings).expect("render");

            let left_luma = region_mean_luma(&img, 45, 55, 70, 105);
            let right_luma = region_mean_luma(&img, 90, 55, 115, 105);
            let diff = right_luma - left_luma;
            let std = region_luma_stddev(&img, 45, 55, 115, 105);
            diffs.push(diff);
            stddevs.push(std);
        }

        assert!(
            diffs[0].abs() < 1.0,
            "ss={ss}: scale=0.0 should be uniform across left/right halves (diff={})",
            diffs[0]
        );
        assert!(
            diffs[1] > 20.0,
            "ss={ss}: scale=1.0 right half facing +X light must be much brighter than left half (diff={})",
            diffs[1]
        );
        assert!(
            diffs[2] > diffs[1] + 5.0,
            "ss={ss}: scale=2.5 ({}) must exceed scale=1.0 ({}) signed contrast",
            diffs[2],
            diffs[1]
        );
        assert!(
            stddevs[2] > stddevs[1] && stddevs[1] > stddevs[0] + 10.0,
            "ss={ss}: stddev must increase monotonically: {stddevs:?}"
        );
    }

    // TANGENT omitted (auto UV-derivative) vs TANGENT present -> same sign and close amplitude.
    let glb_with_t = build_normal_quad_glb(true, 1.0, Some(1.0), Some(&split_x), None);
    let glb_no_t = build_normal_quad_glb(false, 1.0, Some(1.0), Some(&split_x), None);
    let mesh_with_t =
        parse_glb_bytes_with_texture_decoder(&glb_with_t, "with_t", decode_raw_texture_tag)
            .expect("with_t");
    let mesh_no_t = parse_glb_bytes_with_texture_decoder(&glb_no_t, "no_t", decode_raw_texture_tag)
        .expect("no_t");
    assert_eq!(mesh_no_t.tangents.len(), mesh_no_t.vertices.len());

    let settings = solid_bg_settings(160, 160, 1);
    let render = |m: Mesh3D| {
        let mut s = Scene3D::new();
        s.camera = front_camera();
        s.lighting = light.clone();
        s.add_object(SceneObject3D::new("q", "q", m));
        render_scene_frame(&s, 0.0, &settings).expect("render")
    };
    let img_with_t = render(mesh_with_t);
    let img_no_t = render(mesh_no_t);
    assert!(
        max_channel_diff(&img_with_t, &img_no_t) <= 1,
        "auto-computed tangent must match explicit TANGENT within <= 1 channel (got {})",
        max_channel_diff(&img_with_t, &img_no_t)
    );

    // Also verify Y-axis auto-computed tangent matches explicit TANGENT(w=+1.0) (OpenGL Green-Up).
    let split_y = split_y_normal_texture();
    let glb_y_with_t = build_normal_quad_glb(true, 1.0, Some(1.2), Some(&split_y), None);
    let glb_y_no_t = build_normal_quad_glb(false, 1.0, Some(1.2), Some(&split_y), None);
    let mesh_y_with_t =
        parse_glb_bytes_with_texture_decoder(&glb_y_with_t, "y_with_t", decode_raw_texture_tag)
            .expect("y_with_t");
    let mesh_y_no_t =
        parse_glb_bytes_with_texture_decoder(&glb_y_no_t, "y_no_t", decode_raw_texture_tag)
            .expect("y_no_t");
    let light_y = dir_only_lighting(Vec3::new(0.0, -0.7, -0.7));
    let render_y = |m: Mesh3D| {
        let mut s = Scene3D::new();
        s.camera = front_camera();
        s.lighting = light_y.clone();
        s.add_object(SceneObject3D::new("qy", "qy", m));
        render_scene_frame(&s, 0.0, &settings).expect("render y")
    };
    let img_y_with_t = render_y(mesh_y_with_t);
    let img_y_no_t = render_y(mesh_y_no_t);
    assert!(
        max_channel_diff(&img_y_with_t, &img_y_no_t) <= 1,
        "auto-computed Y tangent handedness must match explicit TANGENT(w=+1.0) (max_diff={})",
        max_channel_diff(&img_y_with_t, &img_y_no_t)
    );
    let y_top = region_mean_luma(&img_y_no_t, 55, 45, 105, 70);
    let y_bot = region_mean_luma(&img_y_no_t, 55, 90, 105, 115);
    assert!(
        y_top - y_bot > 20.0,
        "auto-computed Y tangent must keep top half brighter under +Y light (top={y_top}, bot={y_bot})"
    );

    // Double-sided backface viewing from -Z must negate T, B, and N uniformly (glTF 2.0 spec):
    // looking from -Z, the quad's +X half sits on the screen LEFT, and its negated normal
    // faces (-X, 0, -Z) -> brighter under a light whose source sits at (-X, 0, -Z) (ray +X, 0, +Z).
    let glb_back = build_normal_quad_glb(true, 1.0, Some(1.5), Some(&split_x), None);
    let mesh_back = parse_glb_bytes_with_texture_decoder(&glb_back, "back", decode_raw_texture_tag)
        .expect("back");
    let mut s_back = Scene3D::new();
    s_back.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, -3.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    s_back.lighting = dir_only_lighting(Vec3::new(0.7, 0.0, 0.7));
    s_back.add_object(SceneObject3D::new("qb", "qb", mesh_back));
    let img_back = render_scene_frame(&s_back, 0.0, &settings).expect("back render");
    let back_screen_left = region_mean_luma(&img_back, 45, 55, 70, 105);
    let back_screen_right = region_mean_luma(&img_back, 90, 55, 115, 105);
    assert!(
        back_screen_left - back_screen_right > 20.0,
        "double-sided backface must negate T uniformly (screen_left={back_screen_left}, screen_right={back_screen_right})"
    );

    // Non-uniform scale + rotation on the quad keeps signed lighting orientation accurate:
    // rotating 90deg around Z turns the +X split into a +Y split (illuminated by a +Y light!).
    let glb_scaled = build_normal_quad_glb(true, 1.0, Some(1.2), Some(&split_x), None);
    let mesh_scaled =
        parse_glb_bytes_with_texture_decoder(&glb_scaled, "scaled", decode_raw_texture_tag)
            .expect("scaled");
    let mut s_rot = Scene3D::new();
    s_rot.camera = front_camera();
    s_rot.lighting = dir_only_lighting(Vec3::new(0.0, -0.7, -0.7));
    let mut obj_rot = SceneObject3D::new("q", "q", mesh_scaled);
    obj_rot.transform = Transform3D {
        position: Vec3::ZERO,
        rotation_deg: Vec3::new(0.0, 0.0, 90.0), // +X normal rotates to +Y (top half faces +Y light)
        scale: Vec3::new(1.3, 0.85, 1.0),
    };
    s_rot.add_object(obj_rot);
    let img_rot = render_scene_frame(&s_rot, 0.0, &settings).expect("rot render");
    let rot_top = region_mean_luma(&img_rot, 55, 45, 105, 70);
    let rot_bot = region_mean_luma(&img_rot, 55, 90, 105, 115);
    assert!(
        rot_top - rot_bot > 15.0,
        "90deg Z rotation + non-uniform scale must rotate bright side to top half (top={rot_top}, bot={rot_bot})"
    );
}

#[test]
fn s1_tangent_handedness_flip_override_and_single_mesh_entry() {
    let split_y = split_y_normal_texture();
    // Light source at (0, +Y, +Z) -> ray travels toward (0, -0.7, -0.7).
    let light = dir_only_lighting(Vec3::new(0.0, -0.7, -0.7));
    let settings = solid_bg_settings(160, 160, 1);

    let glb_pos_w = build_normal_quad_glb(true, 1.0, Some(1.5), Some(&split_y), None);
    let glb_neg_w = build_normal_quad_glb(true, -1.0, Some(1.5), Some(&split_y), None);
    let mesh_pos_w =
        parse_glb_bytes_with_texture_decoder(&glb_pos_w, "pos_w", decode_raw_texture_tag)
            .expect("pos_w");
    let mesh_neg_w =
        parse_glb_bytes_with_texture_decoder(&glb_neg_w, "neg_w", decode_raw_texture_tag)
            .expect("neg_w");

    let render = |m: &Mesh3D, use_mats: bool| {
        let mut s = Scene3D::new();
        s.camera = front_camera();
        s.lighting = light.clone();
        let mut o = SceneObject3D::new("q", "q", m.clone());
        o.use_mesh_materials = use_mats;
        s.add_object(o);
        render_scene_frame(&s, 0.0, &settings).expect("render")
    };

    let img_pos = render(&mesh_pos_w, true);
    let img_neg = render(&mesh_neg_w, true);
    let pos_diff =
        region_mean_luma(&img_pos, 55, 45, 105, 70) - region_mean_luma(&img_pos, 55, 90, 105, 115);
    let neg_diff =
        region_mean_luma(&img_neg, 55, 45, 105, 70) - region_mean_luma(&img_neg, 55, 90, 105, 115);
    assert!(
        pos_diff * neg_diff < -100.0,
        "TANGENT.w=-1.0 must invert bitangent shading sign (pos={pos_diff}, neg={neg_diff})"
    );

    // use_mesh_materials = false must NOT leak embedded normal map (bit-identical to unmapped).
    let glb_plain = build_normal_quad_glb(true, 1.0, None, None, None);
    let mesh_plain = parse_glb_bytes(&glb_plain, "plain").expect("plain");
    let img_override = render(&mesh_pos_w, false);
    let img_plain_override = render(&mesh_plain, false);
    assert_eq!(
        img_override.pixels, img_plain_override.pixels,
        "use_mesh_materials=false must ignore embedded normal map identically to unmapped mesh"
    );

    // render_single_mesh_into must also apply normal maps.
    let mut single_px = vec![0_u8; (settings.width * settings.height * 4) as usize];
    let mut scratch = RasterScratch::default();
    let params = shitateya_core::features::scene3d::domain::SingleMeshRenderParams {
        mesh: &mesh_pos_w,
        transform: Transform3D::default(),
        material: Material3D::default(),
        use_mesh_materials: true,
        camera: &front_camera(),
        lighting: &light,
        dof: DepthOfFieldConfig::default(),
        settings,
        mesh_already_validated: true,
        allow_internal_parallel: false,
    };
    render_single_mesh_into(&params, &mut scratch, &mut single_px).expect("single mesh render");
    let img_single = RgbaImageBuffer::from_raw_rgba(
        settings.width,
        settings.height,
        single_px,
        settings.alpha_mode,
    )
    .expect("wrap");
    assert_eq!(
        img_single.pixels, img_pos.pixels,
        "render_single_mesh_into must match render_scene_frame for normal-mapped mesh"
    );
}

#[test]
fn s1_normal_map_works_in_mixed_mask_blend_strip() {
    let split_x = split_x_normal_texture();
    let glb = build_normal_quad_glb(true, 1.0, Some(1.5), Some(&split_x), None);
    let mut mesh = parse_glb_bytes_with_texture_decoder(&glb, "blend_quad", decode_raw_texture_tag)
        .expect("parse");
    mesh.materials[0].alpha_mode = AlphaMode3D::Mask(0.5);
    let mut scene = Scene3D::new();
    scene.camera = front_camera();
    scene.lighting = dir_only_lighting(Vec3::new(-0.7, 0.0, -0.7));
    scene.add_object(SceneObject3D::new("mask_q", "mask_q", mesh));
    let img = render_scene_frame(&scene, 0.0, &solid_bg_settings(160, 160, 2)).expect("render");
    let left = region_mean_luma(&img, 45, 55, 70, 105);
    let right = region_mean_luma(&img, 90, 55, 115, 105);
    assert!(
        right - left > 20.0,
        "MASK forward path with ss=2 must still apply normal map (left={left}, right={right})"
    );
}

// ===========================================================================
// S2: Primary directional light soft PCF shadow mapping
// ===========================================================================

fn build_shadow_test_scene(light_dir: Vec3, shadow_cfg: ShadowMapConfig) -> Scene3D {
    let mut scene = Scene3D::new();
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 5.2, 5.2),
        target: Vec3::new(0.0, 0.0, 0.0),
        up: Vec3::UNIT_Y,
        fov_y_deg: 42.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    scene.lighting = dir_only_lighting(light_dir);
    scene.shadow_map = shadow_cfg;

    // Bright flat floor at y = 0.
    let mut floor = SceneObject3D::new("floor", "floor", create_plane_mesh(7.0, 7.0, 4));
    floor.material = Material3D {
        base_color: ColorRgba::new(0.88, 0.88, 0.88, 1.0),
        metallic: 0.0,
        roughness: 0.85,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };
    scene.add_object(floor);

    // Floating blocker cube casting shadow onto floor.
    let mut blocker = SceneObject3D::new("blocker", "blocker", create_cube_mesh(1.1));
    blocker.transform = Transform3D {
        position: Vec3::new(0.0, 1.6, 0.0),
        rotation_deg: Vec3::ZERO,
        scale: Vec3::ONE,
    };
    blocker.material = Material3D {
        base_color: ColorRgba::new(0.35, 0.52, 0.85, 1.0),
        metallic: 0.1,
        roughness: 0.5,
        emissive: ColorRgb::BLACK,
        double_sided: false,
    };
    scene.add_object(blocker);

    scene
}

#[test]
fn s2_shadow_occlusion_lit_preservation_light_flip_and_flags() {
    // Ray travels toward (+X, -Y, 0) -> shadow falls on the +X side of the floor.
    let dir_right = Vec3::new(0.6, -0.8, 0.0);
    let dir_left = Vec3::new(-0.6, -0.8, 0.0);
    let settings = solid_bg_settings(240, 240, 1);

    let img_off = render_scene_frame(
        &build_shadow_test_scene(dir_right, ShadowMapConfig::default()),
        0.0,
        &settings,
    )
    .expect("off");
    let img_on = render_scene_frame(
        &build_shadow_test_scene(dir_right, ShadowMapConfig::soft_studio()),
        0.0,
        &settings,
    )
    .expect("on");

    // Floor shadow region on +X side vs unoccluded floor region on -X side.
    let shadow_x0 = 148;
    let shadow_x1 = 172;
    let lit_x0 = 40;
    let lit_x1 = 68;
    let y0 = 115;
    let y1 = 145;

    let off_shadow = region_mean_luma(&img_off, shadow_x0, y0, shadow_x1, y1);
    let on_shadow = region_mean_luma(&img_on, shadow_x0, y0, shadow_x1, y1);
    let off_lit = region_mean_luma(&img_off, lit_x0, y0, lit_x1, y1);
    let on_lit = region_mean_luma(&img_on, lit_x0, y0, lit_x1, y1);

    assert!(
        off_shadow - on_shadow > 45.0,
        "occluded floor must be substantially darker (off={off_shadow}, on={on_shadow})"
    );
    assert!(
        (off_lit - on_lit).abs() <= 1.0,
        "unoccluded floor must stay bright and match OFF (off={off_lit}, on={on_lit})"
    );
    assert!(
        on_shadow > 35.0,
        "ambient light must prevent shadow region from crushing to pure black (on_shadow={on_shadow})"
    );

    // No shadow acne on unoccluded floor plane.
    let lit_std = region_luma_stddev(&img_on, lit_x0, y0, lit_x1, y1);
    assert!(
        lit_std < 2.0,
        "unoccluded floor must have near-zero variance (no shadow acne), got std={lit_std}"
    );

    // Flipping light X direction must move shadow to the opposite (-X) side.
    let img_flip = render_scene_frame(
        &build_shadow_test_scene(dir_left, ShadowMapConfig::soft_studio()),
        0.0,
        &settings,
    )
    .expect("flip");
    let flip_right = region_mean_luma(&img_flip, shadow_x0, y0, shadow_x1, y1);
    let flip_left = region_mean_luma(&img_flip, 68, y0, 92, y1);
    assert!(
        flip_right > on_shadow + 40.0 && flip_left < off_lit - 40.0,
        "reversing light X must move shadow from +X to -X (flip_right={flip_right}, flip_left={flip_left})"
    );

    // strength = 0.0 must match OFF.
    let zero_cfg = ShadowMapConfig {
        enabled: true,
        strength: 0.0,
        ..ShadowMapConfig::default()
    };
    let img_zero_strength = render_scene_frame(
        &build_shadow_test_scene(dir_right, zero_cfg),
        0.0,
        &settings,
    )
    .expect("strength 0");
    assert!(max_channel_diff(&img_off, &img_zero_strength) <= 1);

    // cast_shadows = false removes cast shadow.
    let mut no_cast_scene = build_shadow_test_scene(dir_right, ShadowMapConfig::soft_studio());
    no_cast_scene.objects[1].cast_shadows = false;
    let img_no_cast = render_scene_frame(&no_cast_scene, 0.0, &settings).expect("no cast");
    assert!(
        (region_mean_luma(&img_no_cast, shadow_x0, y0, shadow_x1, y1) - off_shadow).abs() <= 1.0,
        "cast_shadows=false must prevent blocker from casting shadows"
    );

    // receive_shadows = false removes received shadow on floor.
    let mut no_recv_scene = build_shadow_test_scene(dir_right, ShadowMapConfig::soft_studio());
    no_recv_scene.objects[0].receive_shadows = false;
    let img_no_recv = render_scene_frame(&no_recv_scene, 0.0, &settings).expect("no recv");
    assert!(
        (region_mean_luma(&img_no_recv, shadow_x0, y0, shadow_x1, y1) - off_shadow).abs() <= 1.0,
        "receive_shadows=false must prevent floor from receiving shadows"
    );

    // ss = 2 also renders shadows properly without MSAA fast-path skipping.
    let settings_ss2 = solid_bg_settings(240, 240, 2);
    let img_on_ss2 = render_scene_frame(
        &build_shadow_test_scene(dir_right, ShadowMapConfig::soft_studio()),
        0.0,
        &settings_ss2,
    )
    .expect("on ss2");
    let ss2_shadow = region_mean_luma(&img_on_ss2, shadow_x0, y0, shadow_x1, y1);
    let ss2_lit = region_mean_luma(&img_on_ss2, lit_x0, y0, lit_x1, y1);
    assert!(
        ss2_lit - ss2_shadow > 45.0,
        "ss=2 must preserve crisp soft shadows (lit={ss2_lit}, shadow={ss2_shadow})"
    );
}

#[test]
fn s2_pcf_softness_contact_acne_rear_object_and_secondary_lights() {
    let dir = Vec3::new(0.65, -0.76, 0.0);
    let settings = solid_bg_settings(240, 240, 1);

    let hard_cfg = ShadowMapConfig {
        enabled: true,
        resolution: 256,
        pcf_radius: 0,
        strength: 0.8,
        ..ShadowMapConfig::default()
    };
    let soft_cfg = ShadowMapConfig {
        enabled: true,
        resolution: 256,
        pcf_radius: 2,
        strength: 0.8,
        ..ShadowMapConfig::default()
    };
    let img_hard =
        render_scene_frame(&build_shadow_test_scene(dir, hard_cfg), 0.0, &settings).expect("hard");
    let img_soft =
        render_scene_frame(&build_shadow_test_scene(dir, soft_cfg), 0.0, &settings).expect("soft");

    let count_midtones = |img: &RgbaImageBuffer, lo: f64, hi: f64| -> usize {
        let mut c = 0_usize;
        for y in 95..165 {
            for x in 115..200 {
                let l = luma_of_px(img.pixel(x, y));
                if l > lo && l < hi {
                    c += 1;
                }
            }
        }
        c
    };
    let core_hard = region_mean_luma(&img_hard, 152, 122, 168, 138);
    let lit_hard = region_mean_luma(&img_hard, 40, 122, 60, 138);
    let mid_lo = core_hard + (lit_hard - core_hard) * 0.15;
    let mid_hi = core_hard + (lit_hard - core_hard) * 0.85;
    let hard_mid = count_midtones(&img_hard, mid_lo, mid_hi);
    let soft_mid = count_midtones(&img_soft, mid_lo, mid_hi);
    let core_soft = region_mean_luma(&img_soft, 152, 122, 168, 138);
    assert!(
        soft_mid > hard_mid,
        "pcf_radius=2 must create wider smooth penumbra than pcf_radius=0 (soft={soft_mid}, hard={hard_mid})"
    );
    assert!(
        (core_soft - core_hard).abs() < 12.0,
        "pcf_radius=2 must preserve dark shadow core (soft={core_soft}, hard={core_hard})"
    );

    // Grounded pillar contact check (no detached peter-panning gap right next to base).
    let mut contact_scene = Scene3D::new();
    contact_scene.camera = Camera3D {
        position: Vec3::new(0.0, 2.8, 4.6),
        target: Vec3::new(0.3, 0.3, 0.0),
        up: Vec3::UNIT_Y,
        fov_y_deg: 40.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    contact_scene.lighting = dir_only_lighting(Vec3::new(0.7, -0.7, 0.0));
    contact_scene.shadow_map = ShadowMapConfig::soft_studio();
    let mut floor = SceneObject3D::new("floor", "floor", create_plane_mesh(8.0, 8.0, 4));
    floor.material.base_color = ColorRgba::new(0.9, 0.9, 0.9, 1.0);
    contact_scene.add_object(floor);
    let mut pillar = SceneObject3D::new("pillar", "pillar", create_cube_mesh(1.0));
    pillar.transform.position = Vec3::new(-0.3, 0.5, 0.0); // rests directly on y=0
    pillar.material.base_color = ColorRgba::new(0.3, 0.4, 0.7, 1.0);
    contact_scene.add_object(pillar);
    let img_contact_on = render_scene_frame(&contact_scene, 0.0, &settings).expect("contact on");
    contact_scene.shadow_map.enabled = false;
    let img_contact_off = render_scene_frame(&contact_scene, 0.0, &settings).expect("contact off");
    // Sample floor immediately to the right of the grounded pillar base (+X side).
    let near_base_on = region_mean_luma(&img_contact_on, 128, 126, 140, 140);
    let near_base_off = region_mean_luma(&img_contact_off, 128, 126, 140, 140);
    assert!(
        near_base_off - near_base_on > 35.0,
        "shadow must start immediately at grounded base (no peter-panning): off={near_base_off}, on={near_base_on}"
    );

    // Secondary lighting (emissive + point light + IBL + rim) is NOT attenuated by primary shadow.
    let mut sec_scene = build_shadow_test_scene(dir, ShadowMapConfig::soft_studio());
    sec_scene.objects[0].material.emissive = ColorRgb::new(0.3, 0.25, 0.2);
    sec_scene.lighting.point_lights.push(PointLight {
        position: Vec3::new(1.5, 1.0, 0.5),
        color: ColorRgb::new(0.9, 0.95, 1.0),
        intensity: 1.5,
        range: 10.0,
        enabled: true,
    });
    sec_scene.lighting.environment_preset = StudioEnvPreset::StudioSoftbox;
    sec_scene.lighting.environment_intensity = 0.7;
    sec_scene.lighting.rim_light_intensity = 0.5;
    let img_sec_on = render_scene_frame(&sec_scene, 0.0, &settings).expect("sec on");
    sec_scene.shadow_map.enabled = false;
    let img_sec_off = render_scene_frame(&sec_scene, 0.0, &settings).expect("sec off");
    let sec_on_shadow = region_mean_luma(&img_sec_on, 148, 115, 172, 145);
    let sec_off_shadow = region_mean_luma(&img_sec_off, 148, 115, 172, 145);
    assert!(
        sec_on_shadow > 140.0 && sec_off_shadow > sec_on_shadow,
        "emissive/point/IBL/rim must remain lit inside shadow (on={sec_on_shadow}, off={sec_off_shadow})"
    );

    // Front object casts shadow onto rear vertical wall + combined normal-mapped receiver.
    let split_x = split_x_normal_texture();
    let glb_wall = build_normal_quad_glb(true, 1.0, Some(1.0), Some(&split_x), None);
    let wall_mesh = parse_glb_bytes_with_texture_decoder(&glb_wall, "wall", decode_raw_texture_tag)
        .expect("wall");
    let mut wall_scene = Scene3D::new();
    wall_scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, 5.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    wall_scene.lighting = dir_only_lighting(Vec3::new(0.45, 0.0, -0.89));
    wall_scene.shadow_map = ShadowMapConfig::soft_studio();
    let mut wall = SceneObject3D::new("wall", "wall", wall_mesh);
    wall.transform.scale = Vec3::new(2.2, 2.2, 1.0);
    wall.transform.position = Vec3::new(0.0, 0.0, -0.8);
    wall_scene.add_object(wall);
    let mut front_caster = SceneObject3D::new("caster", "caster", create_cube_mesh(0.7));
    front_caster.transform.position = Vec3::new(-0.3, 0.0, 0.8);
    wall_scene.add_object(front_caster);

    let img_wall_on = render_scene_frame(&wall_scene, 0.0, &settings).expect("wall on");
    wall_scene.shadow_map.enabled = false;
    let img_wall_off = render_scene_frame(&wall_scene, 0.0, &settings).expect("wall off");
    let wall_shadow_on = region_mean_luma(&img_wall_on, 145, 105, 165, 135);
    let wall_shadow_off = region_mean_luma(&img_wall_off, 145, 105, 165, 135);
    assert!(
        wall_shadow_off - wall_shadow_on > 35.0,
        "front caster must shadow rear normal-mapped wall (off={wall_shadow_off}, on={wall_shadow_on})"
    );
    // Verify non-occluded area of the normal-mapped wall keeps its signed X bump contrast!
    let wall_lit_left = region_mean_luma(&img_wall_on, 45, 45, 65, 75);
    let wall_lit_right = region_mean_luma(&img_wall_on, 175, 45, 195, 75);
    assert!(
        wall_lit_left - wall_lit_right > 15.0,
        "normal+shadow combo must preserve bump shading on lit side (left={wall_lit_left}, right={wall_lit_right})"
    );

    // Stepped mesh self-shadowing (single mesh casting onto its own lower tread without acne).
    let mut step_verts = Vec::new();
    let mut step_idx = Vec::new();
    let add_box = |verts: &mut Vec<Vertex3D>,
                   idxs: &mut Vec<u32>,
                   x0: f32,
                   x1: f32,
                   y0: f32,
                   y1: f32,
                   z0: f32,
                   z1: f32| {
        let base = verts.len() as u32;
        let faces: [([Vec3; 4], Vec3); 6] = [
            (
                [
                    Vec3::new(x0, y0, z1),
                    Vec3::new(x1, y0, z1),
                    Vec3::new(x1, y1, z1),
                    Vec3::new(x0, y1, z1),
                ],
                Vec3::UNIT_Z,
            ),
            (
                [
                    Vec3::new(x1, y0, z0),
                    Vec3::new(x0, y0, z0),
                    Vec3::new(x0, y1, z0),
                    Vec3::new(x1, y1, z0),
                ],
                -Vec3::UNIT_Z,
            ),
            (
                [
                    Vec3::new(x1, y0, z1),
                    Vec3::new(x1, y0, z0),
                    Vec3::new(x1, y1, z0),
                    Vec3::new(x1, y1, z1),
                ],
                Vec3::UNIT_X,
            ),
            (
                [
                    Vec3::new(x0, y0, z0),
                    Vec3::new(x0, y0, z1),
                    Vec3::new(x0, y1, z1),
                    Vec3::new(x0, y1, z0),
                ],
                -Vec3::UNIT_X,
            ),
            (
                [
                    Vec3::new(x0, y1, z1),
                    Vec3::new(x1, y1, z1),
                    Vec3::new(x1, y1, z0),
                    Vec3::new(x0, y1, z0),
                ],
                Vec3::UNIT_Y,
            ),
            (
                [
                    Vec3::new(x0, y0, z0),
                    Vec3::new(x1, y0, z0),
                    Vec3::new(x1, y0, z1),
                    Vec3::new(x0, y0, z1),
                ],
                -Vec3::UNIT_Y,
            ),
        ];
        for (k, (corners, n)) in faces.into_iter().enumerate() {
            let b = base + (k * 4) as u32;
            for p in corners {
                verts.push(Vertex3D::new(p, n, Vec2::ZERO));
            }
            idxs.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
        }
    };
    add_box(
        &mut step_verts,
        &mut step_idx,
        -2.5,
        2.5,
        0.0,
        0.3,
        -1.5,
        1.5,
    );
    add_box(
        &mut step_verts,
        &mut step_idx,
        -2.5,
        -0.5,
        0.3,
        1.6,
        -1.5,
        1.5,
    );
    let step_mesh = Mesh3D::new("step", step_verts, step_idx);
    let mut step_scene = Scene3D::new();
    step_scene.camera = Camera3D {
        position: Vec3::new(0.2, 3.8, 4.4),
        target: Vec3::new(0.0, 0.3, 0.0),
        up: Vec3::UNIT_Y,
        fov_y_deg: 42.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    step_scene.lighting = dir_only_lighting(Vec3::new(0.7, -0.7, 0.0));
    step_scene.shadow_map = ShadowMapConfig::soft_studio();
    let mut step_obj = SceneObject3D::new("step", "step", step_mesh);
    step_obj.material = Material3D {
        base_color: ColorRgba::new(0.88, 0.88, 0.88, 1.0),
        metallic: 0.0,
        roughness: 0.85,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };
    step_scene.add_object(step_obj);
    let img_step_on = render_scene_frame(&step_scene, 0.0, &settings).expect("step on");
    step_scene.shadow_map.enabled = false;
    let img_step_off = render_scene_frame(&step_scene, 0.0, &settings).expect("step off");
    let step_shadow_on = region_mean_luma(&img_step_on, 108, 118, 128, 134);
    let step_shadow_off = region_mean_luma(&img_step_off, 108, 118, 128, 134);
    // Sample cleanly inside the sunlit right half of the lower tread (away from step penumbra & edge).
    let step_lit_on = region_mean_luma(&img_step_on, 165, 102, 185, 118);
    let step_lit_off = region_mean_luma(&img_step_off, 165, 102, 185, 118);
    let step_lit_std = region_luma_stddev(&img_step_on, 165, 102, 185, 118);
    assert!(
        step_shadow_off - step_shadow_on > 35.0 && step_lit_on > step_shadow_on + 35.0,
        "stepped mesh must self-shadow lower tread (off={step_shadow_off}, on={step_shadow_on}, lit={step_lit_on})"
    );
    assert!(
        (step_lit_on - step_lit_off).abs() <= 1.0 && step_lit_std < 2.0,
        "stepped mesh lit tread must match OFF and be free of self-shadow acne (on={step_lit_on}, off={step_lit_off}, std={step_lit_std})"
    );
}

#[test]
fn s2_alpha_mask_cutout_shadow_and_disabled_primary_light_fallback() {
    // 3x3 cutout card: opaque border, transparent hole in center.
    let mut card_mesh = create_plane_mesh(2.6, 2.6, 1);
    let mut px = Vec::with_capacity(3 * 3 * 4);
    for y in 0..3 {
        for x in 0..3 {
            let a = if x == 1 && y == 1 { 0 } else { 255 };
            px.extend_from_slice(&[220, 220, 220, a]);
        }
    }
    card_mesh.textures = vec![MeshTexture3D {
        width: 3,
        height: 3,
        pixels: px,
    }];
    card_mesh.materials = vec![MeshMaterial3D {
        base_color: ColorRgba::WHITE,
        metallic: 0.0,
        roughness: 0.8,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: Some(0),
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Mask(0.5),
        emissive_factor: [0.0; 3],
    }];
    card_mesh.triangle_materials = vec![Some(0); card_mesh.triangle_count()];

    let mut scene = Scene3D::new();
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 4.8, 3.8),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 42.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    scene.lighting = dir_only_lighting(Vec3::new(0.0, -1.0, 0.0));
    scene.shadow_map = ShadowMapConfig {
        enabled: true,
        resolution: 512,
        pcf_radius: 0,
        strength: 0.85,
        ..ShadowMapConfig::default()
    };
    let mut floor = SceneObject3D::new("floor", "floor", create_plane_mesh(6.0, 6.0, 2));
    floor.material.base_color = ColorRgba::new(0.9, 0.9, 0.9, 1.0);
    scene.add_object(floor);
    let mut card = SceneObject3D::new("card", "card", card_mesh);
    card.transform.position = Vec3::new(0.0, 1.5, 0.0);
    scene.add_object(card);

    // Move camera slightly to inspect the floor directly underneath the cutout card.
    scene.camera.position = Vec3::new(0.0, 1.2, 4.8);
    scene.camera.target = Vec3::new(0.0, 0.0, 0.0);
    let img = render_scene_frame(&scene, 0.0, &solid_bg_settings(200, 200, 1)).expect("mask");
    let hole_luma = region_mean_luma(&img, 96, 98, 104, 104);
    let rim_luma = region_mean_luma(&img, 72, 98, 82, 104);
    assert!(
        hole_luma > rim_luma + 40.0,
        "ALPHA_MODE_MASK transparent hole must transmit light while opaque rim casts shadow (hole={hole_luma}, rim={rim_luma})"
    );

    // Disabled / zero-intensity primary directional light falls back safely to the next enabled
    // directional light so shadows still follow the active key light.
    let mut multi_light_scene =
        build_shadow_test_scene(Vec3::new(0.6, -0.8, 0.0), ShadowMapConfig::soft_studio());
    multi_light_scene.lighting.directional_lights[0].enabled = false;
    let img_no_primary =
        render_scene_frame(&multi_light_scene, 0.0, &solid_bg_settings(128, 128, 1))
            .expect("disabled primary");
    assert!(img_no_primary.opaque_pixel_count(0) > 1000);

    for (first_enabled, first_intensity) in [(false, 1.4_f32), (true, 0.0_f32)] {
        let mut fallback_scene =
            build_shadow_test_scene(Vec3::new(0.6, -0.8, 0.0), ShadowMapConfig::soft_studio());
        fallback_scene.lighting.directional_lights[0].enabled = first_enabled;
        fallback_scene.lighting.directional_lights[0].intensity = first_intensity;
        fallback_scene
            .lighting
            .directional_lights
            .push(DirectionalLight {
                direction: Vec3::new(-0.6, -0.8, 0.0), // casts shadow on -X side
                color: ColorRgb::WHITE,
                intensity: 1.4,
                enabled: true,
            });
        let img_fb = render_scene_frame(&fallback_scene, 0.0, &solid_bg_settings(240, 240, 1))
            .expect("fallback light render");
        let fb_left_shadow = region_mean_luma(&img_fb, 68, 115, 92, 145);
        let fb_right_lit = region_mean_luma(&img_fb, 148, 115, 172, 145);
        assert!(
            fb_right_lit - fb_left_shadow > 40.0,
            "when directional_lights[0] is enabled={first_enabled}, intensity={first_intensity}, shadow must switch to directional_lights[1] (left={fb_left_shadow}, right={fb_right_lit})"
        );
    }

    // MASK/BLEND mixed strip still receives shadows on opaque floor with ss=2.
    let mut mixed_scene =
        build_shadow_test_scene(Vec3::new(0.6, -0.8, 0.0), ShadowMapConfig::soft_studio());
    let mut glass_pane = SceneObject3D::new("glass", "glass", create_plane_mesh(2.0, 2.0, 1));
    glass_pane.transform.position = Vec3::new(-2.0, 0.8, 1.5);
    glass_pane.material.base_color = ColorRgba::new(0.6, 0.8, 1.0, 0.35);
    glass_pane.cast_shadows = false;
    mixed_scene.add_object(glass_pane);
    let img_mixed_on =
        render_scene_frame(&mixed_scene, 0.0, &solid_bg_settings(240, 240, 2)).expect("mixed on");
    mixed_scene.shadow_map.enabled = false;
    let img_mixed_off =
        render_scene_frame(&mixed_scene, 0.0, &solid_bg_settings(240, 240, 2)).expect("mixed off");
    assert!(
        region_mean_luma(&img_mixed_off, 148, 115, 172, 145)
            - region_mean_luma(&img_mixed_on, 148, 115, 172, 145)
            > 40.0,
        "mixed BLEND strip with ss=2 must still receive primary directional shadows"
    );
}

// ===========================================================================
// S3: Security & boundary guards + exact same-platform determinism
// ===========================================================================

#[test]
fn s3_invalid_normal_and_shadow_inputs_rejected_and_degenerates_safe() {
    let flat_tex = solid_normal_texture(128, 128, 255);

    // Out-of-bounds normalTexture.index MUST fail with ParseError.
    let bad_idx_glb = build_normal_quad_glb(true, 1.0, Some(1.0), Some(&flat_tex), Some(99));
    assert!(matches!(
        parse_glb_bytes_with_texture_decoder(&bad_idx_glb, "bad_idx", decode_raw_texture_tag),
        Err(Scene3DError::ParseError(_))
    ));

    // Negative / out-of-range normalTexture.scale MUST fail with ParseError.
    for bad_scale in [-0.5_f32, 4.5_f32] {
        let bad_scale_glb =
            build_normal_quad_glb(true, 1.0, Some(bad_scale), Some(&flat_tex), None);
        assert!(matches!(
            parse_glb_bytes_with_texture_decoder(
                &bad_scale_glb,
                "bad_scale",
                decode_raw_texture_tag
            ),
            Err(Scene3DError::ParseError(_))
        ));
    }

    // Direct Mesh3D validation rejects invalid normal bindings & invalid textures.
    let mut mesh = create_plane_mesh(2.0, 2.0, 1);
    mesh.materials = vec![MeshMaterial3D::default()];
    mesh.textures = vec![MeshTexture3D {
        width: 1,
        height: 1,
        pixels: vec![128, 128, 255, 255],
    }];
    assert!(mesh.set_material_normal_map(0, 5, 1.0).is_err());
    for bad_scale in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -0.1, 4.1] {
        assert!(mesh.set_material_normal_map(0, 0, bad_scale).is_err());
    }
    mesh.material_normal_maps = vec![Some(NormalMapBinding3D::new(0, f32::NAN))];
    assert!(mesh.validate().is_err());
    mesh.material_normal_maps = vec![Some(NormalMapBinding3D::new(0, 1.0))];
    mesh.textures[0] = MeshTexture3D {
        width: 0,
        height: 0,
        pixels: Vec::new(),
    };
    assert!(mesh.validate().is_err());
    mesh.textures[0] = MeshTexture3D {
        width: 2,
        height: 2,
        pixels: vec![0; 4], // mismatched buffer length
    };
    assert!(mesh.validate().is_err());

    // Degenerate normal pixel values (0,0,0) and (128,128,128) must fall back cleanly to geom normal.
    let settings = solid_bg_settings(96, 96, 1);
    let light = dir_only_lighting(Vec3::new(-0.5, 0.0, -0.86));
    let glb_unmapped = build_normal_quad_glb(true, 1.0, None, None, None);
    let mesh_ref = parse_glb_bytes(&glb_unmapped, "ref").expect("ref");
    let mut ref_scene = Scene3D::new();
    ref_scene.camera = front_camera();
    ref_scene.lighting = light.clone();
    ref_scene.add_object(SceneObject3D::new("q", "q", mesh_ref));
    let img_ref = render_scene_frame(&ref_scene, 0.0, &settings).expect("ref render");

    for (r, g, b) in [(0_u8, 0_u8, 0_u8), (128, 128, 128)] {
        let deg_tex = solid_normal_texture(r, g, b);
        let glb_deg = build_normal_quad_glb(true, 1.0, Some(1.5), Some(&deg_tex), None);
        let mesh_deg =
            parse_glb_bytes_with_texture_decoder(&glb_deg, "deg", decode_raw_texture_tag)
                .expect("deg parse");
        let mut s = Scene3D::new();
        s.camera = front_camera();
        s.lighting = light.clone();
        s.add_object(SceneObject3D::new("q", "q", mesh_deg));
        let img_deg = render_scene_frame(&s, 0.0, &settings).expect("deg render");
        assert!(
            max_channel_diff(&img_ref, &img_deg) <= 1,
            "degenerate normal ({r},{g},{b}) must fall back cleanly to geometric normal"
        );
    }

    // ShadowMapConfig bounds validation rejects out-of-range resolution, PCF, strength, biases.
    let bad_configs = [
        ShadowMapConfig {
            enabled: true,
            resolution: 0,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            resolution: 64,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            resolution: 4097,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            resolution: u32::MAX,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            pcf_radius: 4,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            strength: f32::NAN,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            strength: -0.1,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            strength: 1.5,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            depth_bias: 0.5,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            slope_bias: f32::INFINITY,
            ..ShadowMapConfig::default()
        },
        ShadowMapConfig {
            enabled: true,
            normal_bias: -0.01,
            ..ShadowMapConfig::default()
        },
    ];
    for cfg in bad_configs {
        assert!(
            cfg.validate().is_err(),
            "expected invalid config rejection: {cfg:?}"
        );
        let mut s = Scene3D::new();
        s.shadow_map = cfg;
        assert!(render_scene_frame(&s, 0.0, &settings).is_err());
    }

    // Degenerate UV / zero-area triangle tangent computation produces finite unit tangents.
    let mut deg_mesh = Mesh3D::new(
        "deg_uv",
        vec![
            Vertex3D::new(Vec3::ZERO, Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::ZERO, Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1.0, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    deg_mesh.compute_tangents_from_uv();
    assert!(deg_mesh
        .tangents
        .iter()
        .all(|t| t.iter().all(|c| c.is_finite())));
    assert!(deg_mesh.validate().is_ok());

    // Empty scene, hidden scene, zero-direction light, behind-camera & extreme AABB safe completion.
    let mut empty = Scene3D::new();
    empty.shadow_map = ShadowMapConfig::soft_studio();
    assert!(render_scene_frame(&empty, 0.0, &settings).is_ok());

    let mut hidden =
        build_shadow_test_scene(Vec3::new(0.5, -0.8, 0.0), ShadowMapConfig::soft_studio());
    for o in &mut hidden.objects {
        o.visible = false;
    }
    assert!(render_scene_frame(&hidden, 0.0, &settings).is_ok());

    let mut zero_dir = build_shadow_test_scene(Vec3::ZERO, ShadowMapConfig::soft_studio());
    zero_dir.lighting.directional_lights[0].direction = Vec3::ZERO;
    assert!(render_scene_frame(&zero_dir, 0.0, &settings).is_ok());

    let mut extreme =
        build_shadow_test_scene(Vec3::new(0.5, -0.8, 0.0), ShadowMapConfig::soft_studio());
    extreme.objects[1].transform.position = Vec3::new(1e7, 0.0, -50.0);
    assert!(render_scene_frame(&extreme, 0.0, &settings).is_ok());
}

#[test]
fn s3_exact_same_platform_determinism_scratch_and_parallel_parity() {
    let split_x = split_x_normal_texture();
    let glb = build_normal_quad_glb(true, 1.0, Some(1.3), Some(&split_x), None);
    let wall_mesh =
        parse_glb_bytes_with_texture_decoder(&glb, "wall", decode_raw_texture_tag).expect("wall");

    let mut scene = build_shadow_test_scene(
        Vec3::new(0.55, -0.78, -0.25),
        ShadowMapConfig::soft_studio(),
    );
    let mut wall = SceneObject3D::new("wall", "wall", wall_mesh);
    wall.transform.position = Vec3::new(0.0, 0.5, -1.6);
    wall.transform.scale = Vec3::new(1.5, 1.2, 1.0);
    scene.add_object(wall);

    let settings = solid_bg_settings(192, 192, 2);
    let mut scratch = RasterScratch::default();
    let a = render_scene_frame_with_scratch(&scene, 0.0, &settings, &mut scratch, false)
        .expect("seq 1");
    let b = render_scene_frame_with_scratch(&scene, 0.0, &settings, &mut scratch, false)
        .expect("seq 2");
    let c =
        render_scene_frame_with_scratch(&scene, 0.0, &settings, &mut scratch, true).expect("par");
    assert_eq!(a.pixels, b.pixels, "scratch reuse must be bit-identical");
    assert_eq!(
        a.pixels, c.pixels,
        "parallel vs sequential rendering must be bit-identical"
    );
}

// ===========================================================================
// S4: Wavefront OBJ/MTL `norm`, grayscale `map_Bump`, `-bm`, multi-MTL offset
// ===========================================================================

struct MemoryAssetPort {
    files: BTreeMap<String, Vec<u8>>,
}

impl Scene3DAssetPort for MemoryAssetPort {
    fn read_bytes(&self, path: &str) -> Result<Vec<u8>, Scene3DError> {
        self.files
            .get(path)
            .cloned()
            .ok_or_else(|| Scene3DError::AssetNotFound(path.to_string()))
    }

    fn read_rgba_image(&self, _path: &str) -> Result<RgbaImageBuffer, Scene3DError> {
        Err(Scene3DError::AssetNotFound("unused".to_string()))
    }

    fn decode_image_bytes(&self, bytes: &[u8]) -> Option<RgbaImageBuffer> {
        let tex = decode_raw_texture_tag(bytes)?;
        RgbaImageBuffer::from_raw_rgba(tex.width, tex.height, tex.pixels, AlphaMode::Straight).ok()
    }

    fn write_png(&self, _path: &str, _buffer: &RgbaImageBuffer) -> Result<(), Scene3DError> {
        Ok(())
    }
}

struct NoopVideoPort;

impl Scene3DVideoExportPort for NoopVideoPort {
    fn create_temp_sequence_dir(&self, _label: &str) -> Result<String, Scene3DError> {
        Err(Scene3DError::EngineUnavailable("unused".to_string()))
    }

    fn encode_image_sequence(&self, _request: &VideoEncodeRequest) -> Result<(), Scene3DError> {
        Err(Scene3DError::EngineUnavailable("unused".to_string()))
    }

    fn cleanup_temp_sequence_dir(&self, _dir_path: &str) {}
}

#[test]
fn s4_obj_mtl_norm_grayscale_bump_bm_and_multi_mtl_offset() {
    // 1) Grayscale height ramp along +X converted automatically by `map_Bump`.
    let w = 16_usize;
    let h = 16_usize;
    let mut bump_rgba = Vec::with_capacity(w * h * 4);
    for _y in 0..h {
        for x in 0..w {
            let v = ((x as f32 / (w - 1) as f32) * 255.0).round() as u8;
            bump_rgba.extend_from_slice(&[v, v, v, 255]);
        }
    }
    let bump_bytes = make_raw_texture_tag(w as u32, h as u32, &bump_rgba);
    let norm_bytes = split_x_normal_texture();
    let diffuse_bytes = solid_normal_texture(220, 220, 220);

    let obj_src = "\
mtllib first.mtl
mtllib second.mtl
v -1.0 -1.0 0.0
v 0.0 -1.0 0.0
v 0.0 1.0 0.0
v -1.0 1.0 0.0
v 0.0 -1.0 0.0
v 1.0 -1.0 0.0
v 1.0 1.0 0.0
v 0.0 1.0 0.0
vt 0.0 1.0
vt 1.0 1.0
vt 1.0 0.0
vt 0.0 0.0
vn 0.0 0.0 1.0
usemtl mat_bump
f 1/1/1 2/2/1 3/3/1
f 1/1/1 3/3/1 4/4/1
usemtl mat_norm
f 5/1/1 6/2/1 7/3/1
f 5/1/1 7/3/1 8/4/1
";
    let first_mtl = "\
newmtl mat_bump
Kd 0.8 0.8 0.8
map_Kd diffuse.raw
map_Bump -bm 1.5 bump.raw
";
    let second_mtl = "\
newmtl mat_norm
Kd 0.8 0.8 0.8
norm -bm 2.0 norm_x.raw
";

    let mut files = BTreeMap::new();
    files.insert("scene.obj".to_string(), obj_src.as_bytes().to_vec());
    files.insert("first.mtl".to_string(), first_mtl.as_bytes().to_vec());
    files.insert("second.mtl".to_string(), second_mtl.as_bytes().to_vec());
    files.insert("diffuse.raw".to_string(), diffuse_bytes);
    files.insert("bump.raw".to_string(), bump_bytes);
    files.insert("norm_x.raw".to_string(), norm_bytes);

    let assets = MemoryAssetPort { files };
    let video = NoopVideoPort;
    let flows = Scene3DFlows::new(&assets, &video);
    let mesh = flows.load_mesh_from_file("scene.obj").expect("load obj");
    assert_eq!(mesh.materials.len(), 2);
    assert_eq!(mesh.material_normal_maps.len(), 2);
    let nm0 = mesh.material_normal_map(0).expect("bump normal map");
    let nm1 = mesh.material_normal_map(1).expect("explicit norm map");
    assert!((nm0.scale - 1.5).abs() < 1e-5);
    assert!((nm1.scale - 2.0).abs() < 1e-5);
    assert_ne!(
        nm0.texture_index, nm1.texture_index,
        "multi-MTL tex_offset must keep normal map texture indices distinct"
    );
    assert_eq!(mesh.tangents.len(), mesh.vertices.len());

    // Render and verify the second material (right panel, `norm_x.raw`) shows signed X slope.
    let mut scene = Scene3D::new();
    scene.camera = front_camera();
    scene.lighting = dir_only_lighting(Vec3::new(-0.7, 0.0, -0.7));
    scene.add_object(SceneObject3D::new("obj", "obj", mesh));
    let img = render_scene_frame(&scene, 0.0, &solid_bg_settings(200, 160, 1)).expect("render obj");
    let norm_left = region_mean_luma(&img, 108, 60, 124, 100);
    let norm_right = region_mean_luma(&img, 134, 60, 150, 100);
    assert!(
        norm_right - norm_left > 20.0,
        "second MTL norm map must survive multi-MTL tex_offset remapping (left={norm_left}, right={norm_right})"
    );

    // Verify `norm` `-bm` scale (0.0 vs 1.0 vs 2.0) produces monotonic signed contrast.
    let mut bm_diffs = Vec::new();
    for bm in [0.0_f32, 1.0_f32, 2.0_f32] {
        let mut bm_files = BTreeMap::new();
        let mtl = format!("newmtl m\nKd 0.8 0.8 0.8\nPm 0.0\nPr 0.75\nnorm -bm {bm} n.raw\n");
        let obj = "mtllib m.mtl\nv -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nvt 0 1\nvt 1 1\nvt 1 0\nvt 0 0\nvn 0 0 1\nusemtl m\nf 1/1/1 2/2/1 3/3/1\nf 1/1/1 3/3/1 4/4/1\n";
        bm_files.insert("q.obj".to_string(), obj.as_bytes().to_vec());
        bm_files.insert("m.mtl".to_string(), mtl.as_bytes().to_vec());
        bm_files.insert("n.raw".to_string(), split_x_normal_texture());
        let assets = MemoryAssetPort { files: bm_files };
        let video = NoopVideoPort;
        let f = Scene3DFlows::new(&assets, &video);
        let m = f.load_mesh_from_file("q.obj").expect("load bm obj");
        let mut s = Scene3D::new();
        s.camera = front_camera();
        s.lighting = dir_only_lighting(Vec3::new(-0.7, 0.0, -0.7));
        s.add_object(SceneObject3D::new("q", "q", m));
        let im = render_scene_frame(&s, 0.0, &solid_bg_settings(160, 160, 1)).expect("render bm");
        let d = region_mean_luma(&im, 90, 55, 115, 105) - region_mean_luma(&im, 45, 55, 70, 105);
        bm_diffs.push(d);
    }
    assert!(
        bm_diffs[0].abs() < 1.0 && bm_diffs[1] > 15.0 && bm_diffs[2] > bm_diffs[1] + 5.0,
        "OBJ `norm -bm` 0/1/2 must produce monotonic signed contrast: {bm_diffs:?}"
    );

    // Verify grayscale `map_Bump` height ramp along Y (OpenGL Green-Up):
    // top half slopes up (low at y=0, high at y=15 -> normal tilts UP +Y),
    // bottom half slopes down (high at y=16, low at y=31 -> normal tilts DOWN -Y).
    let mut y_ramp_rgba = Vec::with_capacity(32 * 32 * 4);
    for y in 0..32_usize {
        let h_val = if y < 16 {
            (y as f32 / 15.0) * 255.0
        } else {
            ((31 - y) as f32 / 15.0) * 255.0
        };
        let b = h_val.round() as u8;
        for _x in 0..32_usize {
            y_ramp_rgba.extend_from_slice(&[b, b, b, 255]);
        }
    }
    let mut y_files = BTreeMap::new();
    let y_obj = "mtllib y.mtl\nv -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nvt 0 1\nvt 1 1\nvt 1 0\nvt 0 0\nvn 0 0 1\nusemtl my\nf 1/1/1 2/2/1 3/3/1\nf 1/1/1 3/3/1 4/4/1\n";
    let y_mtl = "newmtl my\nKd 0.8 0.8 0.8\nmap_Bump -bm 2.0 bump_y.raw\n";
    y_files.insert("y.obj".to_string(), y_obj.as_bytes().to_vec());
    y_files.insert("y.mtl".to_string(), y_mtl.as_bytes().to_vec());
    y_files.insert(
        "bump_y.raw".to_string(),
        make_raw_texture_tag(32, 32, &y_ramp_rgba),
    );
    let y_assets = MemoryAssetPort { files: y_files };
    let y_video = NoopVideoPort;
    let y_flows = Scene3DFlows::new(&y_assets, &y_video);
    let y_mesh = y_flows.load_mesh_from_file("y.obj").expect("load y bump");
    let mut y_scene = Scene3D::new();
    y_scene.camera = front_camera();
    y_scene.lighting = dir_only_lighting(Vec3::new(0.0, -0.7, -0.7)); // light from +Y
    y_scene.add_object(SceneObject3D::new("y", "y", y_mesh));
    let y_img =
        render_scene_frame(&y_scene, 0.0, &solid_bg_settings(160, 160, 1)).expect("render y bump");
    let y_top = region_mean_luma(&y_img, 55, 48, 105, 68);
    let y_bot = region_mean_luma(&y_img, 55, 92, 105, 112);
    assert!(
        y_top - y_bot > 15.0,
        "grayscale map_Bump Y-ridge must illuminate upper slope (+Y) brighter than lower slope (-Y): top={y_top}, bot={y_bot}"
    );

    // Direct domain parser compatibility check with empty normal map table.
    let simple_obj = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    let simple = parse_obj_str_with_materials_textures_and_normals(
        simple_obj,
        "simple",
        &BTreeMap::new(),
        &BTreeMap::new(),
        &[],
    )
    .expect("simple obj");
    assert!(simple.material_normal_maps.is_empty());
    assert!(simple.tangents.is_empty());
}
