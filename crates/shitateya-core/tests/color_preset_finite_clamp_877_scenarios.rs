use shitateya_core::features::render::domain::{ColorGradePreset, RenderAdjustment};

fn uniform_offset(val: f64) -> RenderAdjustment {
    RenderAdjustment {
        exposure: val,
        contrast: val,
        highlights: val,
        shadows: val,
        saturation: val,
        temperature: val,
        tint: val,
        sharpness: val,
        vignette: val,
        levels: None,
        hsl: None,
    }
}

fn fields(adj: &RenderAdjustment) -> [(&'static str, f64, f64, f64); 9] {
    [
        ("exposure", adj.exposure, -5.0, 5.0),
        ("contrast", adj.contrast, -1.0, 1.0),
        ("highlights", adj.highlights, -1.0, 1.0),
        ("shadows", adj.shadows, -1.0, 1.0),
        ("saturation", adj.saturation, -1.0, 1.0),
        ("temperature", adj.temperature, -1.0, 1.0),
        ("tint", adj.tint, -1.0, 1.0),
        ("sharpness", adj.sharpness, 0.0, 1.0),
        ("vignette", adj.vignette, -1.0, 1.0),
    ]
}

#[test]
fn color_preset_finite_clamp_877_scenarios() {
    let presets = [
        ("bright_vibrant", ColorGradePreset::BrightVibrant),
        ("cinematic_warm", ColorGradePreset::CinematicWarm),
        ("film_soft", ColorGradePreset::FilmSoft),
        ("monochrome", ColorGradePreset::Monochrome),
    ];

    let mut failures = Vec::new();

    // 1 & 2. Non-finite offsets (NaN, +inf, -inf) must preserve base preset values and pass validate().
    for (case_label, val) in [
        ("nan", f64::NAN),
        ("pos_inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
    ] {
        let offset = uniform_offset(val);
        let mut preserved_all = true;
        let mut validate_all = true;
        for (preset_name, preset) in presets {
            let base = preset.to_adjustment();
            let merged = preset.with_manual_offset(&offset);
            let valid = merged.validate().is_ok();
            if !valid {
                validate_all = false;
                failures.push(format!("{preset_name}/{case_label}: validate() failed"));
            }
            for ((name, got, _, _), (_, expected, _, _)) in
                fields(&merged).into_iter().zip(fields(&base))
            {
                if !got.is_finite() || (got - expected).abs() > 1e-12 {
                    preserved_all = false;
                    failures.push(format!(
                        "{preset_name}/{case_label}/{name}: got={got} expected_base={expected}"
                    ));
                }
            }
        }
        eprintln!(
            "[#877] case={case_label} preserved_all={preserved_all} validate_all={validate_all}"
        );
    }

    // 3. Large finite offsets (including f64::MAX / f64::MIN) must clamp cleanly to [min, max].
    for (case_label, val, expect_max) in [
        ("huge_pos", 100.0, true),
        ("huge_neg", -100.0, false),
        ("f64_max", f64::MAX, true),
        ("f64_min", f64::MIN, false),
    ] {
        let offset = uniform_offset(val);
        let mut clamped_all = true;
        let mut validate_all = true;
        for (preset_name, preset) in presets {
            let merged = preset.with_manual_offset(&offset);
            if merged.validate().is_err() {
                validate_all = false;
                failures.push(format!("{preset_name}/{case_label}: validate() failed"));
            }
            for (name, got, min, max) in fields(&merged) {
                let expected = if expect_max { max } else { min };
                if !got.is_finite() || (got - expected).abs() > 1e-12 {
                    clamped_all = false;
                    failures.push(format!(
                        "{preset_name}/{case_label}/{name}: got={got} expected={expected}"
                    ));
                }
            }
        }
        eprintln!("[#877] case={case_label} clamped_all={clamped_all} validate_all={validate_all}");
    }

    // 4. Normal finite offset preserves exact sum within valid bounds.
    let normal_offset = RenderAdjustment {
        exposure: 0.5,
        contrast: -0.05,
        highlights: 0.1,
        shadows: -0.1,
        saturation: 0.05,
        temperature: -0.02,
        tint: 0.03,
        sharpness: 0.1,
        vignette: -0.05,
        levels: None,
        hsl: None,
    };
    let merged = ColorGradePreset::CinematicWarm.with_manual_offset(&normal_offset);
    let base = ColorGradePreset::CinematicWarm.to_adjustment();
    let valid_normal = merged.validate().is_ok();
    let exp_ok = (merged.exposure - (base.exposure + 0.5)).abs() < 1e-12;
    let sharp_ok = (merged.sharpness - (base.sharpness + 0.1)).abs() < 1e-12;
    eprintln!("[#877] case=normal valid={valid_normal} exp_ok={exp_ok} sharp_ok={sharp_ok}");
    if !valid_normal || !exp_ok || !sharp_ok {
        failures.push(format!(
            "normal: valid={valid_normal} exp_ok={exp_ok} sharp_ok={sharp_ok}"
        ));
    }

    assert!(
        failures.is_empty(),
        "Issue #877 color preset finite clamp failed:\n{}",
        failures.join("\n")
    );
}
