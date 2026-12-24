//! Quantitative scenario verification for Issue #1291:
//! Pure-Rust deterministic hemisphere SSAO + depth/normal-aware bilateral blur,
//! procedural studio HDR IBL (5 presets + custom directional lobes + roughness PBR),
//! HDR soft-knee multi-stage Gaussian bloom, AcesFilmic/Reinhard/Neutral tone mapping,
//! exact IEC 61966-2-1 sRGB OETF, Straight Alpha isolation, determinism, and guards.

use std::f32::consts::{PI, TAU};

use shitateya_core::features::scene3d::domain::{
    apply_hdr_postprocess, compute_ssao_buffer, evaluate_ibl_pbr,
    evaluate_ibl_pbr_uniform_radiance, float_to_u8, linear_to_srgb, sample_ibl_environment,
    CustomDirectionalLobe, HdrPostprocessConfig, IblConfig, IblSurfaceParams, Scene3DError,
    SsaoConfig, StudioIblPreset, ToneMapMode, MAX_IBL_CUSTOM_LOBES, MAX_POSTPROCESS_PIXELS,
};

fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    [v[0] / len, v[1] / len, v[2] / len]
}

fn lum(rgb: [f32; 3]) -> f32 {
    0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

fn variance(values: &[f32]) -> f32 {
    let n = values.len() as f64;
    let mean = values.iter().map(|&v| f64::from(v)).sum::<f64>() / n;
    let v = values
        .iter()
        .map(|&x| {
            let d = f64::from(x) - mean;
            d * d
        })
        .sum::<f64>()
        / n;
    v as f32
}

#[test]
fn scenario_1_ssao_corner_occlusion_flat_and_slanted_planes_range_check_and_bilateral() {
    let w = 64_u32;
    let h = 64_u32;
    let focal_px = (w.min(h) as f32 * 0.5) / 30.0_f32.to_radians().tan();

    // 1A. True 90-degree concave V-groove in perspective view space (60-deg pinhole metric).
    let mut corner_depth = vec![0.0_f32; (w * h) as usize];
    let mut corner_normals = vec![[0.0_f32, 0.0, 1.0]; (w * h) as usize];
    let cx = 32.0_f32;
    let z_valley = 5.0_f32;
    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) as usize;
            let u = (x as f32 - cx) / focal_px;
            if x < 32 {
                // Left wall passing through (0, 0, -z_valley) with normal (+1, 0, +1):
                // u * z - z = -z_valley => z = z_valley / (1 - u)
                corner_depth[idx] = z_valley / (1.0 - u);
                corner_normals[idx] = normalize3([1.0, 0.0, 1.0]);
            } else {
                // Right wall passing through (0, 0, -z_valley) with normal (-1, 0, +1):
                // -u * z - z = -z_valley => z = z_valley / (1 + u)
                corner_depth[idx] = z_valley / (1.0 + u);
                corner_normals[idx] = normalize3([-1.0, 0.0, 1.0]);
            }
        }
    }
    let ssao_cfg = SsaoConfig {
        radius_px: 8.0,
        bias: 0.05,
        power: 1.5,
        sample_count: 32,
        range_check_depth: 2.0,
        bilateral_blur_radius: 2,
    };
    let corner_ao =
        compute_ssao_buffer(&corner_depth, &corner_normals, w, h, &ssao_cfg).expect("corner ssao");
    let crease_ao = corner_ao[(32 * w + 31) as usize];
    let crease_band_mean = (29..=34)
        .map(|x| corner_ao[(32 * w + x) as usize])
        .sum::<f32>()
        / 6.0;
    let far_wall_ao = corner_ao[(32 * w + 6) as usize];
    println!(
        "[SSAO 90-deg Corner] crease_ao={crease_ao:.4}, band_mean={crease_band_mean:.4}, far_wall_ao={far_wall_ao:.4}"
    );
    assert!(
        crease_ao < 0.70,
        "90-deg crease must be strongly occluded (got {crease_ao})"
    );
    assert!(
        crease_band_mean < 0.70,
        "crease band mean must be < 0.70 (got {crease_band_mean})"
    );
    assert!(
        far_wall_ao > 0.92,
        "open wall away from corner must remain clean > 0.92 (got {far_wall_ao})"
    );

    // 1B. Fronto-parallel flat plane (constant depth).
    let flat_depth = vec![5.0_f32; (w * h) as usize];
    let flat_normals = vec![[0.0_f32, 0.0, 1.0]; (w * h) as usize];
    let flat_ao =
        compute_ssao_buffer(&flat_depth, &flat_normals, w, h, &ssao_cfg).expect("flat ssao");
    let flat_min = flat_ao.iter().copied().fold(1.0_f32, f32::min);
    println!("[SSAO Flat Plane] min_ao={flat_min:.4}");
    assert!(
        flat_min > 0.92,
        "flat fronto-parallel plane must stay > 0.92 (got {flat_min})"
    );

    // 1C. Slanted flat plane (normal aligned with exact pinhole depth gradient).
    let mut slant_depth = vec![0.0_f32; (w * h) as usize];
    let mut slant_normals = vec![[0.0_f32, 0.0, 1.0]; (w * h) as usize];
    let k_plane = 0.85_f32; // dz/dx = k_plane * z / focal_px => n = (k_plane, 0, 1).normalize()
    for y in 0..h {
        for x in 0..w {
            let u = (x as f32 - 32.0) / focal_px;
            // Plane equation: k_plane * (u * z) - z = -5.0  =>  z = 5.0 / (1.0 - k_plane * u)
            let z = 5.0 / (1.0 - k_plane * u);
            let idx = (y * w + x) as usize;
            slant_depth[idx] = z;
            slant_normals[idx] = normalize3([k_plane, 0.0, 1.0]);
        }
    }
    let slant_ao =
        compute_ssao_buffer(&slant_depth, &slant_normals, w, h, &ssao_cfg).expect("slanted ssao");
    let mut slant_interior_min = 1.0_f32;
    for y in 10..(h - 10) {
        for x in 10..(w - 10) {
            slant_interior_min = slant_interior_min.min(slant_ao[(y * w + x) as usize]);
        }
    }
    println!("[SSAO Slanted Plane] interior_min={slant_interior_min:.4}");
    assert!(
        slant_interior_min > 0.92,
        "normal-aligned slanted plane must stay > 0.92 without self-occlusion (got {slant_interior_min})"
    );

    // 1D. Step edge range_check: foreground object z=2.0 beside far background wall z=10.0.
    let mut step_depth = vec![10.0_f32; (w * h) as usize];
    let step_normals = vec![[0.0_f32, 0.0, 1.0]; (w * h) as usize];
    for y in 16..48 {
        for x in 16..48 {
            step_depth[(y * w + x) as usize] = 2.0;
        }
    }
    let step_ao =
        compute_ssao_buffer(&step_depth, &step_normals, w, h, &ssao_cfg).expect("step ssao");
    let bg_edge_ao = step_ao[(32 * w + 48) as usize];
    let bg_edge_ao_left = step_ao[(32 * w + 15) as usize];
    let fg_edge_ao = step_ao[(32 * w + 47) as usize];
    println!(
        "[SSAO Step Edge] bg_right={bg_edge_ao:.4}, bg_left={bg_edge_ao_left:.4}, fg_edge={fg_edge_ao:.4}"
    );
    assert!(
        bg_edge_ao > 0.95 && bg_edge_ao_left > 0.95,
        "step edge must have zero dark halo (bg right={bg_edge_ao}, bg left={bg_edge_ao_left})"
    );
    assert!(fg_edge_ao > 0.95);

    // 1E. Infinite background mask (+Infinity) with zero-length normal + adjacent finite pixel safety.
    let mut mask_depth = vec![f32::INFINITY; (w * h) as usize];
    let mut mask_normals = vec![[0.0_f32, 0.0, 0.0]; (w * h) as usize];
    for y in 20..44 {
        for x in 20..44 {
            let idx = (y * w + x) as usize;
            mask_depth[idx] = 5.0;
            mask_normals[idx] = [0.0, 0.0, 1.0];
        }
    }
    let mask_ao =
        compute_ssao_buffer(&mask_depth, &mask_normals, w, h, &ssao_cfg).expect("mask ssao");
    for (&d, &a) in mask_depth.iter().zip(mask_ao.iter()) {
        assert!(a.is_finite());
        if !d.is_finite() {
            assert_eq!(
                a.to_bits(),
                1.0_f32.to_bits(),
                "background must be exact 1.0"
            );
        }
    }
    let adj_fg_ao = mask_ao[(32 * w + 20) as usize];
    println!("[SSAO +Inf Mask] adjacent_fg_ao={adj_fg_ao:.4}");
    assert!(
        adj_fg_ao > 0.92,
        "finite pixel adjacent to +Inf must not darken or NaN (got {adj_fg_ao})"
    );

    // 1F. Bilateral blur variance reduction on noisy flat plane + crisp edge preservation on 90-deg corner.
    let mut noisy_depth = corner_depth.clone();
    for y in 0..h {
        for x in 0..16 {
            let jitter = if ((x + y) % 2) == 0 { 0.03 } else { -0.03 };
            noisy_depth[(y * w + x) as usize] += jitter;
        }
    }
    let cfg_no_blur = SsaoConfig {
        bilateral_blur_radius: 0,
        ..ssao_cfg
    };
    let ao_raw = compute_ssao_buffer(&noisy_depth, &corner_normals, w, h, &cfg_no_blur)
        .expect("raw noisy ssao");
    let ao_blur = compute_ssao_buffer(&noisy_depth, &corner_normals, w, h, &ssao_cfg)
        .expect("blurred noisy ssao");
    let mut patch_raw = Vec::new();
    let mut patch_blur = Vec::new();
    for y in 20..44 {
        for x in 3..13 {
            let idx = (y * w + x) as usize;
            patch_raw.push(ao_raw[idx]);
            patch_blur.push(ao_blur[idx]);
        }
    }
    let var_raw = variance(&patch_raw);
    let var_blur = variance(&patch_blur);
    println!(
        "[SSAO Bilateral] var_raw={var_raw:.6}, var_blur={var_blur:.6}, blur_crease={:.4}, blur_far={:.4}",
        ao_blur[(32 * w + 31) as usize],
        ao_blur[(32 * w + 18) as usize]
    );
    assert!(
        var_blur < var_raw,
        "bilateral blur must reduce local noise variance ({var_blur} vs {var_raw})"
    );
    assert!(ao_blur[(32 * w + 31) as usize] < 0.70);
    assert!(ao_blur[(32 * w + 18) as usize] > 0.92);

    // 1G. Bias and power monotonicity on occluded 90-degree crease pixel.
    let ao_bias_lo = compute_ssao_buffer(
        &corner_depth,
        &corner_normals,
        w,
        h,
        &SsaoConfig {
            bias: 0.02,
            bilateral_blur_radius: 0,
            ..ssao_cfg
        },
    )
    .expect("bias lo");
    let ao_bias_hi = compute_ssao_buffer(
        &corner_depth,
        &corner_normals,
        w,
        h,
        &SsaoConfig {
            bias: 0.45,
            bilateral_blur_radius: 0,
            ..ssao_cfg
        },
    )
    .expect("bias hi");
    let ao_pow_lo = compute_ssao_buffer(
        &corner_depth,
        &corner_normals,
        w,
        h,
        &SsaoConfig {
            power: 0.8,
            bilateral_blur_radius: 0,
            ..ssao_cfg
        },
    )
    .expect("pow lo");
    let ao_pow_hi = compute_ssao_buffer(
        &corner_depth,
        &corner_normals,
        w,
        h,
        &SsaoConfig {
            power: 3.0,
            bilateral_blur_radius: 0,
            ..ssao_cfg
        },
    )
    .expect("pow hi");
    let cidx = (32 * w + 31) as usize;
    println!(
        "[SSAO Monotonicity] bias 0.02->0.45: {:.4}->{:.4}, power 0.8->3.0: {:.4}->{:.4}",
        ao_bias_lo[cidx], ao_bias_hi[cidx], ao_pow_lo[cidx], ao_pow_hi[cidx]
    );
    assert!(ao_bias_hi[cidx] > ao_bias_lo[cidx]);
    assert!(ao_pow_hi[cidx] < ao_pow_lo[cidx]);
}

#[test]
fn scenario_2_ibl_presets_rotation_custom_lobes_roughness_fresnel_energy_and_ao() {
    let presets = StudioIblPreset::all();
    assert_eq!(presets.len(), 5);

    // 2A. All 5 presets produce distinct non-zero HDR signatures.
    let probe_dirs = [
        [0.0, 1.0, 0.0],
        [0.7, 0.3, 0.6],
        [-0.75, 0.25, 0.6],
        [0.0, -0.5, 0.8],
    ];
    let mut signatures = Vec::new();
    for preset in presets {
        let mut sig = Vec::new();
        for dir in probe_dirs {
            let rgb = sample_ibl_environment(preset, dir, 0.2, 0.0).expect("sample preset");
            sig.push(rgb);
        }
        println!(
            "[IBL Preset] {:14} up={:?} left={:?} right={:?}",
            preset.as_str(),
            sig[0],
            sig[2],
            sig[1]
        );
        assert!(sig.iter().any(|c| lum(*c) > 0.01));
        signatures.push((preset, sig));
    }
    for i in 0..signatures.len() {
        for j in (i + 1)..signatures.len() {
            let diff: f32 = signatures[i]
                .1
                .iter()
                .zip(signatures[j].1.iter())
                .map(|(a, b)| (a[0] - b[0]).abs() + (a[1] - b[1]).abs() + (a[2] - b[2]).abs())
                .sum();
            assert!(
                diff > 0.25,
                "presets {:?} and {:?} too similar (diff={diff})",
                signatures[i].0,
                signatures[j].0
            );
        }
    }

    // 2B. Y-axis rotation shifts peak direction and matches at 0 / 2*PI.
    let noir_peak_dir = normalize3([0.65, 0.58, 0.49]);
    let rot_90 = PI * 0.5;
    let rotated_target = [noir_peak_dir[2], noir_peak_dir[1], -noir_peak_dir[0]];
    let s0 = sample_ibl_environment(StudioIblPreset::NoirKey, noir_peak_dir, 0.08, 0.0).unwrap();
    let s_rot_moved =
        sample_ibl_environment(StudioIblPreset::NoirKey, rotated_target, 0.08, rot_90).unwrap();
    let s_rot_old =
        sample_ibl_environment(StudioIblPreset::NoirKey, noir_peak_dir, 0.08, rot_90).unwrap();
    let s_tau = sample_ibl_environment(StudioIblPreset::NoirKey, noir_peak_dir, 0.08, TAU).unwrap();
    println!(
        "[IBL Rotation] orig={:.3}, rotated_at_new_peak={:.3}, rotated_at_old_dir={:.3}, tau={:.3}",
        lum(s0),
        lum(s_rot_moved),
        lum(s_rot_old),
        lum(s_tau)
    );
    assert!(lum(s_rot_moved) > lum(s_rot_old) * 5.0);
    assert!((lum(s0) - lum(s_tau)).abs() < 1e-4);

    // 2C. Custom directional lobe boosts aligned reflection strictly more than opposite side.
    let base_cfg = IblConfig {
        preset: StudioIblPreset::NoirKey,
        intensity: 1.0,
        rotation_rad: 0.0,
        custom_lobes: Vec::new(),
    };
    let lobe_dir = normalize3([0.0, 0.0, 1.0]);
    let lobe_cfg = IblConfig {
        custom_lobes: vec![CustomDirectionalLobe {
            direction: lobe_dir,
            color_rgb: [2.0, 1.0, 0.5],
            angular_softness: 0.15,
        }],
        ..base_cfg.clone()
    };
    let surf_aligned = IblSurfaceParams {
        normal: [0.0, 0.0, 1.0],
        view_dir: [0.0, 0.0, 1.0],
        albedo: [0.9, 0.9, 0.9],
        metallic: 1.0,
        roughness: 0.1,
        ao: 1.0,
    };
    let surf_opposite = IblSurfaceParams {
        normal: [0.0, 0.0, -1.0],
        view_dir: [0.0, 0.0, -1.0],
        ..surf_aligned
    };
    let delta_aligned = lum(evaluate_ibl_pbr(&lobe_cfg, &surf_aligned).unwrap())
        - lum(evaluate_ibl_pbr(&base_cfg, &surf_aligned).unwrap());
    let delta_opposite = lum(evaluate_ibl_pbr(&lobe_cfg, &surf_opposite).unwrap())
        - lum(evaluate_ibl_pbr(&base_cfg, &surf_opposite).unwrap());
    println!(
        "[IBL Custom Lobe] delta_aligned={delta_aligned:.4}, delta_opposite={delta_opposite:.4}"
    );
    assert!(delta_aligned > 0.5);
    assert!(delta_aligned > delta_opposite * 10.0);

    // 2D. Roughness contrast: mirror metal (0.05) vs matte (0.95) across reflection directions.
    let softbox_cfg = IblConfig {
        preset: StudioIblPreset::StudioSoftbox,
        ..Default::default()
    };
    let mut mirror_vals = Vec::new();
    let mut matte_vals = Vec::new();
    for i in 0..36 {
        let theta = (i as f32) / 36.0 * TAU;
        let elev = 0.25 + 0.35 * (theta * 2.0).sin();
        let n = normalize3([theta.cos(), elev, theta.sin()]);
        let surf_m = IblSurfaceParams {
            normal: n,
            view_dir: n,
            albedo: [0.95, 0.95, 0.95],
            metallic: 1.0,
            roughness: 0.05,
            ao: 1.0,
        };
        let surf_r = IblSurfaceParams {
            roughness: 0.95,
            ..surf_m
        };
        mirror_vals.push(lum(evaluate_ibl_pbr(&softbox_cfg, &surf_m).unwrap()));
        matte_vals.push(lum(evaluate_ibl_pbr(&softbox_cfg, &surf_r).unwrap()));
    }
    let m_min = mirror_vals.iter().copied().fold(f32::INFINITY, f32::min);
    let m_max = mirror_vals.iter().copied().fold(0.0_f32, f32::max);
    let m_mean = mirror_vals.iter().sum::<f32>() / mirror_vals.len() as f32;
    let r_min = matte_vals.iter().copied().fold(f32::INFINITY, f32::min);
    let r_max = matte_vals.iter().copied().fold(0.0_f32, f32::max);
    let r_mean = matte_vals.iter().sum::<f32>() / matte_vals.len() as f32;
    let m_ratio = m_max / m_mean;
    let r_ratio = r_max / r_mean;
    println!(
        "[IBL Roughness] mirror(0.05): min={m_min:.3}, max={m_max:.3}, peak/mean={m_ratio:.3} | matte(0.95): min={r_min:.3}, max={r_max:.3}, peak/mean={r_ratio:.3}"
    );
    assert!(m_ratio > r_ratio * 2.0);
    assert!((m_max - m_min) > (r_max - r_min) * 5.0);

    // 2E. Unconfounded Schlick Fresnel under uniform isotropic environment.
    let dielectric_normal_inc = IblSurfaceParams {
        normal: [0.0, 0.0, 1.0],
        view_dir: [0.0, 0.0, 1.0],
        albedo: [0.0, 0.0, 0.0], // isolate pure specular Fresnel response
        metallic: 0.0,
        roughness: 0.05,
        ao: 1.0,
    };
    let grazing_v = normalize3([(1.0_f32 - 0.1 * 0.1).sqrt(), 0.0, 0.1]);
    let dielectric_grazing = IblSurfaceParams {
        view_dir: grazing_v,
        ..dielectric_normal_inc
    };
    let f_normal =
        lum(
            evaluate_ibl_pbr_uniform_radiance([1.0, 1.0, 1.0], &dielectric_normal_inc, 1.0)
                .unwrap(),
        );
    let f_grazing =
        lum(evaluate_ibl_pbr_uniform_radiance([1.0, 1.0, 1.0], &dielectric_grazing, 1.0).unwrap());
    println!("[IBL Fresnel Uniform] N.V=1.0: {f_normal:.4}, N.V=0.1: {f_grazing:.4}");
    assert!(f_grazing > f_normal * 4.0);

    // 2F. Energy conservation (<= incident * intensity) and metallic kD == 0.
    for metallic in [0.0_f32, 0.5, 1.0] {
        for roughness in [0.05_f32, 0.35, 0.7, 0.95] {
            for nv in [0.1_f32, 0.5, 1.0] {
                let v = normalize3([(1.0 - nv * nv).max(0.0).sqrt(), 0.0, nv]);
                let s = IblSurfaceParams {
                    normal: [0.0, 0.0, 1.0],
                    view_dir: v,
                    albedo: [1.0, 1.0, 1.0],
                    metallic,
                    roughness,
                    ao: 1.0,
                };
                let out = evaluate_ibl_pbr_uniform_radiance([1.0, 1.0, 1.0], &s, 1.0).unwrap();
                for c in out {
                    assert!(
                        c <= 1.0 + 1e-5,
                        "energy conservation violated: m={metallic} r={roughness} nv={nv} out={c}"
                    );
                }
            }
        }
    }
    // Pure metal (albedo=[1,1,1], metallic=1.0) where normal faces NoirKey bright light
    // while reflection vector R points away into dark space must NOT leak diffuse irradiance.
    let noir_cfg = IblConfig {
        preset: StudioIblPreset::NoirKey,
        intensity: 1.0,
        rotation_rad: 0.0,
        custom_lobes: Vec::new(),
    };
    let n_key = normalize3([0.65, 0.58, 0.49]);
    let tangent_dir = normalize3([-0.49, 0.0, 0.65]);
    // Grazing view so R reflects far off the key lobe into dark studio backdrop.
    let v_miss = normalize3([
        n_key[0] * 0.25 + tangent_dir[0] * 0.97,
        n_key[1] * 0.25 + tangent_dir[1] * 0.97,
        n_key[2] * 0.25 + tangent_dir[2] * 0.97,
    ]);
    let metal_dark_r = IblSurfaceParams {
        normal: n_key,
        view_dir: v_miss,
        albedo: [1.0, 1.0, 1.0],
        metallic: 1.0,
        roughness: 0.05,
        ao: 1.0,
    };
    let diel_same = IblSurfaceParams {
        metallic: 0.0,
        ..metal_dark_r
    };
    let m_lum = lum(evaluate_ibl_pbr(&noir_cfg, &metal_dark_r).unwrap());
    let d_lum = lum(evaluate_ibl_pbr(&noir_cfg, &diel_same).unwrap());
    println!("[IBL kD==0 NoirKey] metal_dark_R={m_lum:.4}, dielectric_same={d_lum:.4}");
    assert!(
        m_lum < 0.05 && d_lum > 0.20,
        "pure metal must not leak diffuse irradiance (metal={m_lum}, dielectric={d_lum})"
    );

    // 2G. AO multiplication: ao=0.0 zeroes diffuse (dielectric) and attenuates specular (metal).
    let ao1 = evaluate_ibl_pbr(&softbox_cfg, &surf_aligned).unwrap();
    let ao0 = evaluate_ibl_pbr(
        &softbox_cfg,
        &IblSurfaceParams {
            ao: 0.0,
            ..surf_aligned
        },
    )
    .unwrap();
    let diel_ao1 = evaluate_ibl_pbr(
        &softbox_cfg,
        &IblSurfaceParams {
            metallic: 0.0,
            ao: 1.0,
            ..surf_aligned
        },
    )
    .unwrap();
    let diel_ao0 = evaluate_ibl_pbr(
        &softbox_cfg,
        &IblSurfaceParams {
            metallic: 0.0,
            ao: 0.0,
            ..surf_aligned
        },
    )
    .unwrap();
    println!(
        "[IBL AO] metal 1->0: {:.4}->{:.4} | dielectric 1->0: {:.4}->{:.4}",
        lum(ao1),
        lum(ao0),
        lum(diel_ao1),
        lum(diel_ao0)
    );
    assert!(lum(ao0) < lum(ao1));
    assert!(ao0.iter().all(|&c| c.is_finite() && c >= 0.0));
    assert!(lum(diel_ao1) > 0.10);
    assert_eq!(diel_ao0, [0.0, 0.0, 0.0]);
}

#[test]
fn scenario_3_hdr_soft_knee_bloom_radial_falloff_mip_radius_and_alpha_weight() {
    let w = 48_u32;
    let h = 48_u32;

    // 3A. Sub-threshold image produces strictly zero bloom.
    let sub_hdr = vec![[0.4_f32, 0.4, 0.4, 1.0]; (w * h) as usize];
    let cfg_hard = HdrPostprocessConfig {
        bloom_threshold: 1.0,
        bloom_soft_knee: 0.0,
        bloom_intensity: 0.8,
        bloom_radius_px: 6.0,
        bloom_mip_levels: 4,
        exposure_ev: 0.0,
        tone_map: ToneMapMode::AcesFilmic,
    };
    let cfg_zero_int = HdrPostprocessConfig {
        bloom_intensity: 0.0,
        ..cfg_hard
    };
    let out_sub = apply_hdr_postprocess(&sub_hdr, w, h, None, &cfg_hard).unwrap();
    let out_sub_zero = apply_hdr_postprocess(&sub_hdr, w, h, None, &cfg_zero_int).unwrap();
    assert_eq!(out_sub.report.bloom_active_pixels, 0);
    assert_eq!(out_sub.rgba8, out_sub_zero.rgba8);

    // 3B. Soft-knee transition band: luminance 0.75 in (1.0 - 0.5, 1.0).
    let knee_hdr = vec![[0.75_f32, 0.75, 0.75, 1.0]; (w * h) as usize];
    let out_knee_off = apply_hdr_postprocess(&knee_hdr, w, h, None, &cfg_hard).unwrap();
    let out_knee_on = apply_hdr_postprocess(
        &knee_hdr,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_soft_knee: 0.5,
            ..cfg_hard
        },
    )
    .unwrap();
    assert_eq!(out_knee_off.report.bloom_active_pixels, 0);
    assert_eq!(out_knee_on.report.bloom_active_pixels, (w * h) as usize);

    // 3C. Isolated emissive hotspot produces smooth radially decaying halo.
    let mut spot = vec![[0.05_f32, 0.05, 0.05, 1.0]; (w * h) as usize];
    spot[(24 * w + 24) as usize] = [6.0, 6.0, 6.0, 1.0];
    let cfg_bloom = HdrPostprocessConfig {
        bloom_threshold: 1.5,
        bloom_soft_knee: 0.5,
        bloom_intensity: 1.0,
        bloom_radius_px: 8.0,
        bloom_mip_levels: 4,
        exposure_ev: 0.0,
        tone_map: ToneMapMode::Reinhard,
    };
    let out_spot = apply_hdr_postprocess(&spot, w, h, None, &cfg_bloom).unwrap();
    let out_spot_base = apply_hdr_postprocess(
        &spot,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_intensity: 0.0,
            ..cfg_bloom
        },
    )
    .unwrap();
    let sample_r = |img: &[u8], dx: u32| img[((24 * w + 24 + dx) * 4) as usize];
    let b0 = sample_r(&out_spot_base.rgba8, 2);
    let r1 = sample_r(&out_spot.rgba8, 1);
    let r2 = sample_r(&out_spot.rgba8, 2);
    let r4 = sample_r(&out_spot.rgba8, 4);
    let r8 = sample_r(&out_spot.rgba8, 8);
    println!(
        "[Bloom Radial] active={}, base@r2={b0}, r1={r1}, r2={r2}, r4={r4}, r8={r8}",
        out_spot.report.bloom_active_pixels
    );
    assert_eq!(out_spot.report.bloom_active_pixels, 1);
    assert!(r2 > b0, "bloom must raise neighboring pixel luminance");
    assert!(
        r1 >= r2 && r2 > r4 && r4 >= r8,
        "bloom halo must decay radially"
    );

    // 3D. Decoupled mip_levels & radius_px responsiveness + zero-radius no-spread.
    let out_zero_r = apply_hdr_postprocess(
        &spot,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_radius_px: 0.0,
            ..cfg_bloom
        },
    )
    .unwrap();
    assert_eq!(out_zero_r.rgba8, out_spot_base.rgba8);

    // Fixed radius=6.0, vary mip_levels 1 vs 5.
    let cfg_decoupled = HdrPostprocessConfig {
        bloom_intensity: 3.0,
        ..cfg_bloom
    };
    let out_mip1 = apply_hdr_postprocess(
        &spot,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_mip_levels: 1,
            bloom_radius_px: 6.0,
            ..cfg_decoupled
        },
    )
    .unwrap();
    let out_mip5 = apply_hdr_postprocess(
        &spot,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_mip_levels: 5,
            bloom_radius_px: 6.0,
            ..cfg_decoupled
        },
    )
    .unwrap();
    let far_mip1 = sample_r(&out_mip1.rgba8, 10);
    let far_mip5 = sample_r(&out_mip5.rgba8, 10);
    // Fixed mip_levels=1, vary radius_px 2.0 vs 12.0 (isolates Gaussian blur radius).
    let out_r2 = apply_hdr_postprocess(
        &spot,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_mip_levels: 1,
            bloom_radius_px: 2.0,
            ..cfg_decoupled
        },
    )
    .unwrap();
    let out_r12 = apply_hdr_postprocess(
        &spot,
        w,
        h,
        None,
        &HdrPostprocessConfig {
            bloom_mip_levels: 1,
            bloom_radius_px: 12.0,
            ..cfg_decoupled
        },
    )
    .unwrap();
    let far_r2 = sample_r(&out_r2.rgba8, 6);
    let far_r12 = sample_r(&out_r12.rgba8, 6);
    println!(
        "[Bloom Decoupled] r=6 mip1/mip5@r10={far_mip1}/{far_mip5} | mip=1 r2/r12@r6={far_r2}/{far_r12}"
    );
    assert!(far_mip5 > far_mip1, "higher mip_levels must spread farther");
    assert!(far_r12 > far_r2, "larger radius_px must spread farther");

    // 3E. Semi-transparent emitter (alpha=0.5) contributes strictly less bloom than opaque (alpha=1.0).
    let mut spot_half = vec![[0.05_f32, 0.05, 0.05, 1.0]; (w * h) as usize];
    spot_half[(24 * w + 24) as usize] = [6.0, 6.0, 6.0, 0.5];
    let out_half = apply_hdr_postprocess(&spot_half, w, h, None, &cfg_bloom).unwrap();
    let r2_half = sample_r(&out_half.rgba8, 2);
    println!("[Bloom Alpha Weight] opaque@r2={r2}, half_alpha@r2={r2_half}");
    assert!(r2_half < r2 && r2_half > b0);
}

#[test]
fn scenario_4_tonemap_modes_exposure_srgb_and_report_accuracy() {
    let samples = [0.0_f32, 0.05, 0.25, 0.5, 1.0, 2.0, 4.0, 10.0];
    let hdr: Vec<[f32; 4]> = samples.iter().map(|&v| [v, v, v, 1.0]).collect();

    let mut curves = Vec::new();
    for mode in [
        ToneMapMode::AcesFilmic,
        ToneMapMode::Reinhard,
        ToneMapMode::Neutral,
    ] {
        let cfg = HdrPostprocessConfig {
            bloom_intensity: 0.0,
            exposure_ev: 0.0,
            tone_map: mode,
            ..Default::default()
        };
        let out = apply_hdr_postprocess(&hdr, samples.len() as u32, 1, None, &cfg).unwrap();
        let u8s: Vec<u8> = (0..samples.len()).map(|i| out.rgba8[i * 4]).collect();
        println!("[ToneMap {mode:?}] {:?}", u8s);
        assert_eq!(u8s[0], 0);
        for w in u8s.windows(2) {
            assert!(w[1] >= w[0], "{mode:?} must be non-decreasing: {u8s:?}");
        }
        // Strict non-hard-clip check above 1.0: 1.0 < 4.0 < 10.0 (indices 4, 6, 7).
        assert!(
            u8s[4] < u8s[6] && u8s[6] < u8s[7],
            "{mode:?} must compress HDR > 1.0 smoothly without hard clip: {u8s:?}"
        );
        curves.push(u8s);
    }
    assert_ne!(curves[0], curves[1]);
    assert_ne!(curves[0], curves[2]);
    assert_ne!(curves[1], curves[2]);

    // Exposure +/-1 EV exact 2^ev linear parity.
    let cfg_0ev = HdrPostprocessConfig {
        bloom_intensity: 0.0,
        exposure_ev: 0.0,
        tone_map: ToneMapMode::Reinhard,
        ..Default::default()
    };
    let out_0 = apply_hdr_postprocess(&[[1.0, 1.0, 1.0, 1.0]], 1, 1, None, &cfg_0ev).unwrap();
    let out_p1 = apply_hdr_postprocess(
        &[[0.5, 0.5, 0.5, 1.0]],
        1,
        1,
        None,
        &HdrPostprocessConfig {
            exposure_ev: 1.0,
            ..cfg_0ev
        },
    )
    .unwrap();
    let out_m1 = apply_hdr_postprocess(
        &[[2.0, 2.0, 2.0, 1.0]],
        1,
        1,
        None,
        &HdrPostprocessConfig {
            exposure_ev: -1.0,
            ..cfg_0ev
        },
    )
    .unwrap();
    let out_mid_p1 = apply_hdr_postprocess(
        &[[0.5, 0.5, 0.5, 1.0]],
        1,
        1,
        None,
        &HdrPostprocessConfig {
            exposure_ev: 1.0,
            ..cfg_0ev
        },
    )
    .unwrap();
    let out_mid_0 = apply_hdr_postprocess(&[[0.5, 0.5, 0.5, 1.0]], 1, 1, None, &cfg_0ev).unwrap();
    let out_mid_m1 = apply_hdr_postprocess(
        &[[0.5, 0.5, 0.5, 1.0]],
        1,
        1,
        None,
        &HdrPostprocessConfig {
            exposure_ev: -1.0,
            ..cfg_0ev
        },
    )
    .unwrap();
    println!(
        "[Exposure] 0.5 @ -1/0/+1 EV = {}/{}/{}, parity 1.0@0 == 0.5@+1 == 2.0@-1: {}/{}/{}",
        out_mid_m1.rgba8[0],
        out_mid_0.rgba8[0],
        out_mid_p1.rgba8[0],
        out_0.rgba8[0],
        out_p1.rgba8[0],
        out_m1.rgba8[0]
    );
    assert_eq!(out_0.rgba8, out_p1.rgba8);
    assert_eq!(out_0.rgba8, out_m1.rgba8);
    assert!(out_mid_m1.rgba8[0] < out_mid_0.rgba8[0]);
    assert!(out_mid_0.rgba8[0] < out_mid_p1.rgba8[0]);

    // Exact sRGB OETF verification (toe <= 0.0031308 and midtone) with Reinhard.
    let toe_hdr = 0.002_f32;
    let mid_hdr = 0.25_f32;
    let out_srgb =
        apply_hdr_postprocess(&[[toe_hdr, mid_hdr, 1.0, 1.0]], 1, 1, None, &cfg_0ev).unwrap();
    let exp_r = float_to_u8(linear_to_srgb(toe_hdr / (1.0 + toe_hdr)));
    let exp_g = float_to_u8(linear_to_srgb(mid_hdr / (1.0 + mid_hdr)));
    let exp_b = float_to_u8(linear_to_srgb(0.5));
    assert!((out_srgb.rgba8[0] as i32 - exp_r as i32).abs() <= 1);
    assert!((out_srgb.rgba8[1] as i32 - exp_g as i32).abs() <= 1);
    assert!((out_srgb.rgba8[2] as i32 - exp_b as i32).abs() <= 1);

    // Report fields accuracy with AO buffer and transparent pixel.
    let ao_buf = [0.5_f32, 1.0, 0.25, 1.0];
    let rep_hdr = [
        [0.5, 0.5, 0.5, 1.0],
        [5.0, 5.0, 5.0, 1.0],
        [0.0, 0.0, 0.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    let rep_out = apply_hdr_postprocess(&rep_hdr, 2, 2, Some(&ao_buf), &cfg_0ev).unwrap();
    assert_eq!(rep_out.report.width, 2);
    assert_eq!(rep_out.report.height, 2);
    assert!((rep_out.report.mean_ao - 0.6875).abs() < 1e-5);
    assert!((rep_out.report.min_ao - 0.25).abs() < 1e-5);
    assert!((rep_out.report.peak_hdr_luminance - 5.0).abs() < 1e-4);
    assert_eq!(rep_out.report.transparent_pixels, 1);

    // Verify clipped_output_pixels > 0 when ACES saturates at HDR=10.0.
    let clip_out = apply_hdr_postprocess(
        &[[10.0, 10.0, 10.0, 1.0], [0.2, 0.2, 0.2, 1.0]],
        2,
        1,
        None,
        &HdrPostprocessConfig {
            bloom_intensity: 0.0,
            tone_map: ToneMapMode::AcesFilmic,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(clip_out.report.clipped_output_pixels, 1);

    // Extreme finite HDR + +16 EV must saturate cleanly to white (zero Inf/Inf NaN black inversion).
    for mode in [
        ToneMapMode::AcesFilmic,
        ToneMapMode::Reinhard,
        ToneMapMode::Neutral,
    ] {
        let extreme = apply_hdr_postprocess(
            &[[1.0e20, f32::MAX, 1.0e30, 1.0], [0.0, 0.0, 0.0, 1.0]],
            2,
            1,
            None,
            &HdrPostprocessConfig {
                bloom_threshold: 1.0,
                bloom_soft_knee: 0.5,
                bloom_intensity: 2.0,
                bloom_radius_px: 4.0,
                bloom_mip_levels: 2,
                exposure_ev: 16.0,
                tone_map: mode,
            },
        )
        .unwrap();
        assert_eq!(
            &extreme.rgba8[0..4],
            &[255, 255, 255, 255],
            "{mode:?} extreme HDR must saturate to white without NaN black inversion"
        );
        assert!(extreme.report.peak_hdr_luminance.is_finite());
    }
}

#[test]
fn scenario_5_straight_alpha_isolation_determinism_and_tiny_odd_dimensions() {
    // 5A. Hidden RGB perturbation invariance on transparent pixels adjacent to emissive pixels.
    let w = 16_u32;
    let h = 16_u32;
    let mut base = vec![[0.2_f32, 0.2, 0.2, 1.0]; (w * h) as usize];
    let mut perturbed = base.clone();
    base[(8 * w + 8) as usize] = [5.0, 4.0, 3.0, 1.0];
    perturbed[(8 * w + 8) as usize] = [5.0, 4.0, 3.0, 1.0];
    // Transparent pixels directly adjacent to the emissive pixel!
    for &(tx, ty) in &[(7_u32, 8), (9, 8), (8, 7), (8, 9), (0, 0)] {
        let idx = (ty * w + tx) as usize;
        base[idx] = [0.0, 0.0, 0.0, 0.0];
        perturbed[idx] = [500.0, 250.0, 100.0, 0.0];
    }
    let cfg = HdrPostprocessConfig::default();
    let out_base = apply_hdr_postprocess(&base, w, h, None, &cfg).unwrap();
    let out_pert = apply_hdr_postprocess(&perturbed, w, h, None, &cfg).unwrap();
    assert_eq!(out_base.rgba8, out_pert.rgba8);
    assert_eq!(out_base.report, out_pert.report);
    for &(tx, ty) in &[(7_u32, 8), (9, 8), (8, 7), (8, 9), (0, 0)] {
        let o = ((ty * w + tx) * 4) as usize;
        assert_eq!(&out_pert.rgba8[o..o + 4], &[0, 0, 0, 0]);
    }

    // 5B. Bit-exact determinism across SSAO, IBL, and HDR postprocess.
    let d33 = vec![4.0_f32; 33 * 19];
    let n33 = vec![[0.0_f32, 0.0, 1.0]; 33 * 19];
    let ssao_cfg = SsaoConfig::default();
    let s1 = compute_ssao_buffer(&d33, &n33, 33, 19, &ssao_cfg).unwrap();
    let s2 = compute_ssao_buffer(&d33, &n33, 33, 19, &ssao_cfg).unwrap();
    for (a, b) in s1.iter().zip(s2.iter()) {
        assert_eq!(a.to_bits(), b.to_bits());
    }
    let ibl_cfg = IblConfig::default();
    let surf = IblSurfaceParams {
        normal: [0.2, 0.8, 0.5],
        view_dir: [0.0, 0.2, 1.0],
        albedo: [0.8, 0.5, 0.3],
        metallic: 0.7,
        roughness: 0.25,
        ao: 0.85,
    };
    let i1 = evaluate_ibl_pbr(&ibl_cfg, &surf).unwrap();
    let i2 = evaluate_ibl_pbr(&ibl_cfg, &surf).unwrap();
    for (a, b) in i1.iter().zip(i2.iter()) {
        assert_eq!(a.to_bits(), b.to_bits());
    }
    let out_a = apply_hdr_postprocess(&base, w, h, None, &cfg).unwrap();
    let out_b = apply_hdr_postprocess(&base, w, h, None, &cfg).unwrap();
    assert_eq!(out_a.rgba8, out_b.rgba8);
    assert_eq!(out_a.report, out_b.report);

    // 5C. Tiny/odd dimensions (1x1, 3x3, 65x47) and degenerate scenes.
    for &(dw, dh) in &[(1_u32, 1), (3, 3), (65, 47)] {
        let len = (dw * dh) as usize;
        // All background SSAO
        let bg_ao = compute_ssao_buffer(
            &vec![f32::INFINITY; len],
            &vec![[0.0, 0.0, 0.0]; len],
            dw,
            dh,
            &ssao_cfg,
        )
        .unwrap();
        assert!(bg_ao.iter().all(|&v| v.to_bits() == 1.0_f32.to_bits()));

        // All transparent HDR (both None and Some(ao_buffer) must report mean_ao=1.0, min_ao=1.0).
        let tr =
            apply_hdr_postprocess(&vec![[99.0, 99.0, 99.0, 0.0]; len], dw, dh, None, &cfg).unwrap();
        assert!(tr.rgba8.iter().all(|&b| b == 0));
        assert_eq!(tr.report.transparent_pixels, len);
        assert_eq!(tr.report.peak_hdr_luminance, 0.0);
        assert_eq!(tr.report.clipped_output_pixels, 0);
        assert_eq!(tr.report.mean_ao, 1.0);
        assert_eq!(tr.report.min_ao, 1.0);
        let tr_ao = apply_hdr_postprocess(
            &vec![[99.0, 99.0, 99.0, 0.0]; len],
            dw,
            dh,
            Some(&vec![0.5_f32; len]),
            &cfg,
        )
        .unwrap();
        assert_eq!(tr_ao.report.mean_ao, 1.0);
        assert_eq!(tr_ao.report.min_ao, 1.0);

        // All zero HDR opaque
        let zr =
            apply_hdr_postprocess(&vec![[0.0, 0.0, 0.0, 1.0]; len], dw, dh, None, &cfg).unwrap();
        for c in zr.rgba8.as_chunks::<4>().0 {
            assert_eq!(c, &[0, 0, 0, 255]);
        }
    }
    println!(
        "[Safety] Straight Alpha perturbation invariance, to_bits() determinism, and 1x1/3x3/65x47 verified."
    );
}

#[test]
fn scenario_6_pre_allocation_guards_and_invalid_input_rejection() {
    fn is_invalid<T>(r: Result<T, Scene3DError>) -> bool {
        matches!(r, Err(Scene3DError::InvalidConfig(_)))
    }
    let ssao_ok = SsaoConfig::default();
    let hdr_ok = HdrPostprocessConfig::default();

    // Dimension / overflow / budget guards (checked before allocation!).
    assert!(is_invalid(compute_ssao_buffer(&[], &[], 0, 0, &ssao_ok)));
    assert!(is_invalid(compute_ssao_buffer(&[], &[], 0, 16, &ssao_ok)));
    assert!(is_invalid(compute_ssao_buffer(&[], &[], 16, 0, &ssao_ok)));
    assert!(is_invalid(compute_ssao_buffer(
        &[],
        &[],
        65536,
        65536,
        &ssao_ok
    )));
    assert!(is_invalid(compute_ssao_buffer(
        &[],
        &[],
        4097,
        4096,
        &ssao_ok
    )));
    assert!(is_invalid(apply_hdr_postprocess(&[], 0, 0, None, &hdr_ok)));
    assert!(is_invalid(apply_hdr_postprocess(
        &[],
        65536,
        65536,
        None,
        &hdr_ok
    )));
    assert!(is_invalid(apply_hdr_postprocess(
        &[],
        4097,
        4096,
        None,
        &hdr_ok
    )));
    const { assert!(MAX_POSTPROCESS_PIXELS == 16_777_216) };

    // Length mismatches.
    assert!(is_invalid(compute_ssao_buffer(
        &[1.0; 3],
        &[[0.0, 0.0, 1.0]; 4],
        2,
        2,
        &ssao_ok
    )));
    assert!(is_invalid(compute_ssao_buffer(
        &[1.0; 4],
        &[[0.0, 0.0, 1.0]; 3],
        2,
        2,
        &ssao_ok
    )));
    assert!(is_invalid(apply_hdr_postprocess(
        &[[0.0; 4]; 3],
        2,
        2,
        None,
        &hdr_ok
    )));
    assert!(is_invalid(apply_hdr_postprocess(
        &[[0.0, 0.0, 0.0, 1.0]; 4],
        2,
        2,
        Some(&[1.0; 3]),
        &hdr_ok
    )));

    // SSAO invalid configs and pixel values.
    for bad in [
        SsaoConfig {
            radius_px: 0.0,
            ..ssao_ok
        },
        SsaoConfig {
            radius_px: f32::NAN,
            ..ssao_ok
        },
        SsaoConfig {
            bias: -0.1,
            ..ssao_ok
        },
        SsaoConfig {
            power: 0.0,
            ..ssao_ok
        },
        SsaoConfig {
            sample_count: 3,
            ..ssao_ok
        },
        SsaoConfig {
            sample_count: 65,
            ..ssao_ok
        },
        SsaoConfig {
            range_check_depth: 0.0,
            ..ssao_ok
        },
        SsaoConfig {
            range_check_depth: f32::INFINITY,
            ..ssao_ok
        },
        SsaoConfig {
            bilateral_blur_radius: 7,
            ..ssao_ok
        },
    ] {
        assert!(is_invalid(compute_ssao_buffer(
            &[1.0],
            &[[0.0, 0.0, 1.0]],
            1,
            1,
            &bad
        )));
    }
    for bad_d in [0.0_f32, -1.0, f32::NAN, f32::NEG_INFINITY] {
        assert!(is_invalid(compute_ssao_buffer(
            &[bad_d],
            &[[0.0, 0.0, 1.0]],
            1,
            1,
            &ssao_ok
        )));
    }
    // Zero-length normal rejected on foreground pixel, non-finite normal rejected everywhere.
    assert!(is_invalid(compute_ssao_buffer(
        &[2.0],
        &[[0.0, 0.0, 0.0]],
        1,
        1,
        &ssao_ok
    )));
    assert!(is_invalid(compute_ssao_buffer(
        &[f32::INFINITY],
        &[[f32::NAN, 0.0, 1.0]],
        1,
        1,
        &ssao_ok
    )));

    // IBL invalid configs, lobes, and surface params.
    let surf_ok = IblSurfaceParams {
        normal: [0.0, 0.0, 1.0],
        view_dir: [0.0, 0.0, 1.0],
        albedo: [0.5, 0.5, 0.5],
        metallic: 0.5,
        roughness: 0.5,
        ao: 1.0,
    };
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig {
            intensity: -0.1,
            ..Default::default()
        },
        &surf_ok
    )));
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig {
            rotation_rad: f32::NAN,
            ..Default::default()
        },
        &surf_ok
    )));
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig {
            custom_lobes: vec![
                CustomDirectionalLobe {
                    direction: [0.0, 1.0, 0.0],
                    color_rgb: [1.0, 1.0, 1.0],
                    angular_softness: 0.2,
                };
                MAX_IBL_CUSTOM_LOBES + 1
            ],
            ..Default::default()
        },
        &surf_ok
    )));
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig {
            custom_lobes: vec![CustomDirectionalLobe {
                direction: [0.0, 0.0, 0.0],
                color_rgb: [1.0, 1.0, 1.0],
                angular_softness: 0.2,
            }],
            ..Default::default()
        },
        &surf_ok
    )));
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig {
            custom_lobes: vec![CustomDirectionalLobe {
                direction: [0.0, 1.0, 0.0],
                color_rgb: [-0.1, 1.0, 1.0],
                angular_softness: 0.2,
            }],
            ..Default::default()
        },
        &surf_ok
    )));
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig::default(),
        &IblSurfaceParams {
            normal: [0.0, 0.0, 0.0],
            ..surf_ok
        }
    )));
    assert!(is_invalid(evaluate_ibl_pbr(
        &IblConfig::default(),
        &IblSurfaceParams {
            roughness: 1.5,
            ..surf_ok
        }
    )));
    assert!(is_invalid(sample_ibl_environment(
        StudioIblPreset::StudioSoftbox,
        [0.0, 0.0, 0.0],
        0.5,
        0.0
    )));

    // HDR invalid configs and pixels.
    for bad in [
        HdrPostprocessConfig {
            bloom_threshold: -0.1,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            bloom_soft_knee: 1.2,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            bloom_intensity: -0.5,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            bloom_radius_px: -1.0,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            bloom_mip_levels: 0,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            bloom_mip_levels: 7,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            exposure_ev: 20.0,
            ..hdr_ok
        },
        HdrPostprocessConfig {
            exposure_ev: f32::NAN,
            ..hdr_ok
        },
    ] {
        assert!(is_invalid(apply_hdr_postprocess(
            &[[0.5, 0.5, 0.5, 1.0]],
            1,
            1,
            None,
            &bad
        )));
    }
    for bad_px in [
        [f32::NAN, 0.0, 0.0, 1.0],
        [f32::INFINITY, 0.0, 0.0, 1.0],
        [-0.1, 0.0, 0.0, 1.0],
        [0.5, 0.5, 0.5, 1.1],
        [0.5, 0.5, 0.5, -0.1],
    ] {
        assert!(is_invalid(apply_hdr_postprocess(
            &[bad_px],
            1,
            1,
            None,
            &hdr_ok
        )));
    }
    assert!(is_invalid(apply_hdr_postprocess(
        &[[0.5, 0.5, 0.5, 1.0]],
        1,
        1,
        Some(&[1.2]),
        &hdr_ok
    )));
    assert!(is_invalid(apply_hdr_postprocess(
        &[[0.5, 0.5, 0.5, 1.0]],
        1,
        1,
        Some(&[f32::NAN]),
        &hdr_ok
    )));
    println!("[Guards] All invalid configs, overflow, budget, and pixel rejections passed.");
}
