use shitateya_core::features::timeline::domain::{
    evaluate_particle_layer_at_frame_rational, ParticleKind, ParticleLayer, ParticleLayerDepth,
    RationalFps,
};

fn base_layer(kind: ParticleKind) -> ParticleLayer {
    ParticleLayer {
        id: "pt-1046".to_string(),
        name: "テスト粒子".to_string(),
        enabled: true,
        kind,
        depth: ParticleLayerDepth::Front,
        start_ms: 0,
        duration_ms: 2000,
        seed: 42,
        density: 12,
        angle_deg: 12.0,
        wind_speed: 0.35,
        size_px: 12.0,
        speed: 1.15,
        opacity: 0.85,
        color_hex: "#bfe8ff".to_string(),
        density_overrides: Vec::new(),
    }
}

fn assert_all_particles_finite(
    label: &str,
    particles: &[shitateya_core::features::timeline::domain::EvaluatedParticle],
) {
    assert!(!particles.is_empty(), "{label}: 粒子が空になりました");
    for p in particles {
        assert!(
            p.x_px.is_finite()
                && p.y_px.is_finite()
                && p.width_px.is_finite()
                && p.height_px.is_finite()
                && p.rotation_rad.is_finite(),
            "{label}: 粒子 #{} に非有限値が含まれています: x={}, y={}, w={}, h={}, rot={}",
            p.index,
            p.x_px,
            p.y_px,
            p.width_px,
            p.height_px,
            p.rotation_rad
        );
    }
}

fn fingerprint(particles: &[shitateya_core::features::timeline::domain::EvaluatedParticle]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for p in particles {
        for v in [p.x_px, p.y_px, p.width_px, p.height_px, p.rotation_rad] {
            for b in v.to_bits().to_le_bytes() {
                hash ^= u64::from(b);
                hash = hash.wrapping_mul(0x0000_0100_0000_01b3u64);
            }
        }
        for b in p.rgba {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3u64);
        }
    }
    hash
}

#[test]
fn scenario_1_non_finite_and_extreme_params_produce_finite_particles() {
    let rate = RationalFps::FPS_30;
    let bad_values = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MAX,
        f64::MIN,
    ];

    let mut invalid_cases = 0usize;
    let mut total_cases = 0usize;

    for kind in [ParticleKind::Rain, ParticleKind::Confetti] {
        for &val in &bad_values {
            for field in ["angle_deg", "speed", "wind_speed", "size_px", "scale"] {
                let mut layer = base_layer(kind);
                let mut scale = 1.0;
                match field {
                    "angle_deg" => layer.angle_deg = val,
                    "speed" => layer.speed = val,
                    "wind_speed" => layer.wind_speed = val,
                    "size_px" => layer.size_px = val,
                    "scale" => scale = val,
                    _ => unreachable!(),
                }
                total_cases += 1;
                let particles =
                    evaluate_particle_layer_at_frame_rational(&layer, 15, rate, 320, 180, scale);
                let label = format!("{kind:?}.{field}={val}");
                let has_non_finite = particles.iter().any(|p| {
                    !(p.x_px.is_finite()
                        && p.y_px.is_finite()
                        && p.width_px.is_finite()
                        && p.height_px.is_finite()
                        && p.rotation_rad.is_finite())
                });
                if has_non_finite {
                    invalid_cases += 1;
                    let first = particles
                        .iter()
                        .find(|p| {
                            !(p.x_px.is_finite()
                                && p.y_px.is_finite()
                                && p.width_px.is_finite()
                                && p.height_px.is_finite()
                                && p.rotation_rad.is_finite())
                        })
                        .unwrap();
                    eprintln!(
                        "NON_FINITE {label}: idx={} x={} y={} w={} h={} rot={}",
                        first.index,
                        first.x_px,
                        first.y_px,
                        first.width_px,
                        first.height_px,
                        first.rotation_rad
                    );
                } else {
                    assert_all_particles_finite(&label, &particles);
                }
            }
        }
    }

    eprintln!("SCENARIO_1_SUMMARY: total_cases={total_cases} invalid_cases={invalid_cases}");
    assert_eq!(
        invalid_cases, 0,
        "非有限値・極端値混入ケース {total_cases} 件中 {invalid_cases} 件で出力に非有限値が含まれました"
    );
}

#[test]
fn scenario_2_non_finite_opacity_returns_empty() {
    let rate = RationalFps::FPS_30;
    let mut non_empty = 0usize;

    for kind in [ParticleKind::Rain, ParticleKind::Confetti] {
        for opacity in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut layer = base_layer(kind);
            layer.opacity = opacity;
            let particles =
                evaluate_particle_layer_at_frame_rational(&layer, 15, rate, 320, 180, 1.0);
            if !particles.is_empty() {
                non_empty += 1;
                eprintln!(
                    "NON_EMPTY_OPACITY {kind:?}.opacity={opacity}: len={}",
                    particles.len()
                );
            }
        }
    }

    eprintln!("SCENARIO_2_SUMMARY: non_empty_cases={non_empty}");
    assert_eq!(
        non_empty, 0,
        "非有限 opacity なのに空配列を返さなかったケースが {non_empty} 件ありました"
    );
}

#[test]
fn scenario_3_normal_finite_layers_unchanged() {
    let rate = RationalFps::FPS_30;

    let rain = evaluate_particle_layer_at_frame_rational(
        &base_layer(ParticleKind::Rain),
        15,
        rate,
        320,
        180,
        1.0,
    );
    let confetti = evaluate_particle_layer_at_frame_rational(
        &base_layer(ParticleKind::Confetti),
        15,
        rate,
        320,
        180,
        1.0,
    );

    assert_all_particles_finite("rain_normal", &rain);
    assert_all_particles_finite("confetti_normal", &confetti);
    assert_eq!(rain.len(), 12);
    assert_eq!(confetti.len(), 12);

    assert_eq!(fingerprint(&rain), 0x5a921cbb0355baee);
    assert_eq!(fingerprint(&confetti), 0x1d8f99aec10875de);

    // 非有限 scale が最小サイズへ崩壊せず 1.0 倍相当に正規化されることを確認する。
    for bad_scale in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let rain_bad_scale = evaluate_particle_layer_at_frame_rational(
            &base_layer(ParticleKind::Rain),
            15,
            rate,
            320,
            180,
            bad_scale,
        );
        assert_eq!(fingerprint(&rain_bad_scale), fingerprint(&rain));
    }

    eprintln!(
        "SCENARIO_3_BASELINE: rain_len={} rain_p0=({:.6},{:.6},{:.6},{:.6},{:.6}) rain_hash={:#018x}",
        rain.len(),
        rain[0].x_px,
        rain[0].y_px,
        rain[0].width_px,
        rain[0].height_px,
        rain[0].rotation_rad,
        fingerprint(&rain),
    );
    eprintln!(
        "SCENARIO_3_BASELINE: confetti_len={} confetti_p0=({:.6},{:.6},{:.6},{:.6},{:.6}) confetti_hash={:#018x}",
        confetti.len(),
        confetti[0].x_px,
        confetti[0].y_px,
        confetti[0].width_px,
        confetti[0].height_px,
        confetti[0].rotation_rad,
        fingerprint(&confetti),
    );
}
