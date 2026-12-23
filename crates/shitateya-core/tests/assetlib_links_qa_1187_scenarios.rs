//! 利用者シナリオ: 共有素材ライブラリーと作品素材リンク管理の境界安全・決定性・後方互換 QA（Issue #1187）。
//!
//! 正本: `docs/system/scenarios/assetlib-links-qa-1187.md`

use std::path::Path;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    extract_extension_lower, extract_filename, extract_gltf_companion_refs,
    extract_mtl_texture_refs, extract_obj_companion_refs, join_safe_rel_dir, normalize_tags,
    validate_entry_id, validate_safe_rel_path, AssetCreationRecipe, AssetGeometrySpecs,
    AssetLibraryEntry, AssetLibraryKind, AssetLibraryQuery, DEFAULT_ASSET_RATING,
};
use shitateya_core::features::project::domain::asset_links::{
    assets_folder_name, bundle_settings_manifest_filename, candidate_file_names,
    candidate_model_subdir_names, candidate_project_file_names, compute_dedup_savings,
    extract_gltf_companion_uris, extract_mtl_texture_uris, extract_obj_mtllib_uris,
    group_asset_references, is_path_inside_or_equal, is_relative_reference,
    is_safe_portable_relative_path, match_relink_candidate, portable_reference, resolve_reference,
    safe_relative_companion_subpath, AssetMove, AssetReference, AssetRelinkReport, AssetRemap,
    AssetUser, AssetUserKind, MultiProjectBundleReport, PortableSettingsManifest, RelinkMatch,
    LOSSLESS_DEDUP_SAVINGS_KIND, PORTABLE_SETTINGS_MANIFEST_FILENAME,
};
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};

fn sample_entry() -> AssetLibraryEntry {
    AssetLibraryEntry {
        id: "studio_speaker_01".to_string(),
        title: "精密スタジオスピーカー".to_string(),
        kind: AssetLibraryKind::Model3d,
        original_filename: "speaker.glb".to_string(),
        stored_rel_path: "asset/speaker.glb".to_string(),
        companion_rel_paths: vec!["asset/textures/brass.png".to_string()],
        thumbnail_rel_path: Some("thumbnail.png".to_string()),
        file_size_bytes: 0,
        geometry: Some(AssetGeometrySpecs {
            format: "glb".to_string(),
            vertex_count: 120,
            triangle_count: 60,
            material_count: 1,
            bounds_size: [1.8, 2.4, 1.2],
            has_textures: true,
        }),
        recipe: AssetCreationRecipe {
            language: Some("python".to_string()),
            script: Some("import trimesh\n\tprint('ok')\r\n# end\r".to_string()),
            prompt: Some("アルミ筐体\nスタジオ照明\r\n\t正面アングル".to_string()),
            quality_notes: "面取り0.5mm\n法線滑らか\t確認済み".to_string(),
            style_summary: "精密プロダクト調".to_string(),
            tags: vec!["speaker".to_string(), "Product".to_string()],
            rating: 5,
        },
        created_at_iso: "2026-12-23T00:00:00Z".to_string(),
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        used_in_projects: vec!["案件A".to_string()],
    }
}

#[test]
fn scenario_1_asset_library_string_hygiene_multiline_compat_rating_and_geometry() {
    // 1.1 validate_entry_id
    for ok_id in ["a", "studio_speaker-01", &"x".repeat(80)] {
        assert!(
            validate_entry_id(ok_id).is_ok(),
            "expected ok id: {ok_id:?}"
        );
    }
    for bad_id in [
        "",
        " ",
        " a",
        "a ",
        &"x".repeat(81),
        "a/b",
        "a\\b",
        "..",
        "日本語",
        "a\nb",
        "a\rb",
        "a\tb",
        "a\0b",
        "a\u{2028}b",
        "a\u{2029}b",
        "\u{feff}a",
    ] {
        assert!(
            validate_entry_id(bad_id).is_err(),
            "expected bad id rejected: {bad_id:?}"
        );
    }

    // 1.2 & 1.3 baseline valid entry with multiline \n, \r\n, \t, lone \r, and file_size_bytes == 0
    let base = sample_entry();
    assert!(base.validate().is_ok());

    // Empty created_at_iso / updated_at_iso preserved for backward compatibility
    let mut empty_ts = base.clone();
    empty_ts.created_at_iso = String::new();
    empty_ts.updated_at_iso = String::new();
    assert!(empty_ts.validate().is_ok());

    // Single-line forbidden chars rejected before trim()
    for bad in [
        "ok\n",
        "\rok",
        "\tok",
        "a\0b",
        "a\x0bb",
        "a\x0cb",
        "a\x1fb",
        "a\x7fb",
        "a\u{0085}b",
        "\u{2028}ok",
        "ok\u{2029}",
        "\u{feff}ok",
    ] {
        let mut e = base.clone();
        e.title = bad.to_string();
        assert!(e.validate().is_err(), "title must reject {bad:?}");

        let mut e = base.clone();
        e.original_filename = format!("{bad}.glb");
        assert!(
            e.validate().is_err(),
            "original_filename must reject {bad:?}"
        );

        let mut e = base.clone();
        e.created_at_iso = bad.to_string();
        assert!(e.validate().is_err(), "created_at_iso must reject {bad:?}");

        let mut e = base.clone();
        e.updated_at_iso = bad.to_string();
        assert!(e.validate().is_err(), "updated_at_iso must reject {bad:?}");

        let mut e = base.clone();
        e.used_in_projects = vec![bad.to_string()];
        assert!(
            e.validate().is_err(),
            "used_in_projects must reject {bad:?}"
        );

        let mut e = base.clone();
        e.geometry.as_mut().unwrap().format = bad.to_string();
        assert!(e.validate().is_err(), "geometry.format must reject {bad:?}");

        let mut r = base.recipe.clone();
        r.language = Some(bad.to_string());
        assert!(
            r.validate().is_err(),
            "recipe.language direct validate must reject {bad:?}"
        );
        assert!(
            r.normalized().validate().is_err(),
            "recipe.language normalized must not mask {bad:?}"
        );

        let mut r = base.recipe.clone();
        r.style_summary = bad.to_string();
        assert!(
            r.validate().is_err(),
            "recipe.style_summary direct validate must reject {bad:?}"
        );
        assert!(
            r.normalized().validate().is_err(),
            "recipe.style_summary normalized must not mask {bad:?}"
        );

        let mut r = base.recipe.clone();
        r.tags = vec![bad.to_string()];
        assert!(
            r.validate().is_err(),
            "recipe.tags direct validate must reject {bad:?}"
        );
        assert!(
            r.normalized().validate().is_err(),
            "recipe.tags normalized must not mask {bad:?}"
        );
    }

    // original_filename separator, dot, and drive-prefix checks (speaker.glb stays valid)
    for bad_name in [
        "dir/speaker.glb",
        "dir\\speaker.glb",
        ".",
        "..",
        "C:",
        "C:foo.glb",
        "   ",
        "\u{3000}",
    ] {
        let mut e = base.clone();
        e.original_filename = bad_name.to_string();
        assert!(
            e.validate().is_err(),
            "original_filename must reject {bad_name:?}"
        );
    }

    // Direct validate() rejects blank tags and blank language without going through normalized()
    for blank in ["", "   ", "\u{3000}"] {
        let r_tag = AssetCreationRecipe {
            tags: vec![blank.to_string()],
            ..Default::default()
        };
        assert!(
            r_tag.validate().is_err(),
            "direct validate must reject blank tag {blank:?}"
        );

        let r_lang = AssetCreationRecipe {
            language: Some(blank.to_string()),
            ..Default::default()
        };
        assert!(
            r_lang.validate().is_err(),
            "direct validate must reject blank language {blank:?}"
        );
    }

    // 1.3 Multiline forbidden chars not masked by normalized()
    for bad_ml in [
        "\u{2028}ok",
        "ok\u{2029}",
        "\u{2028}",
        "\u{feff}ok",
        "a\0b",
        "\x0bok",
        "\x0cok",
        "\u{0085}ok",
        "a\x7fb",
    ] {
        let r_prompt = AssetCreationRecipe {
            prompt: Some(bad_ml.to_string()),
            ..Default::default()
        };
        assert!(r_prompt.validate().is_err());
        assert!(
            r_prompt.normalized().validate().is_err(),
            "prompt normalized must not mask {bad_ml:?}"
        );

        let r_notes = AssetCreationRecipe {
            quality_notes: bad_ml.to_string(),
            ..Default::default()
        };
        assert!(r_notes.validate().is_err());
        assert!(
            r_notes.normalized().validate().is_err(),
            "quality_notes normalized must not mask {bad_ml:?}"
        );

        let r_script = AssetCreationRecipe {
            script: Some(bad_ml.to_string()),
            ..Default::default()
        };
        assert!(r_script.validate().is_err());
        assert!(
            r_script.normalized().validate().is_err(),
            "script normalized must not mask {bad_ml:?}"
        );
    }

    // Blank multiline script still normalizes to None cleanly
    let blank_script = AssetCreationRecipe {
        script: Some("\n   \t\r\n".to_string()),
        ..Default::default()
    }
    .normalized();
    assert_eq!(blank_script.script, None);
    assert!(blank_script.validate().is_ok());

    // 1.4 Rating boundaries
    for ok_rating in 1..=5 {
        let r = AssetCreationRecipe {
            rating: ok_rating,
            ..Default::default()
        };
        assert!(r.validate().is_ok());
    }
    for bad_rating in [0u8, 6, 255] {
        let r = AssetCreationRecipe {
            rating: bad_rating,
            ..Default::default()
        };
        assert!(r.validate().is_err());
    }
    assert_eq!(
        AssetCreationRecipe {
            rating: 0,
            ..Default::default()
        }
        .normalized()
        .rating,
        DEFAULT_ASSET_RATING
    );
    for invalid_after_norm in [6u8, 255] {
        assert!(AssetCreationRecipe {
            rating: invalid_after_norm,
            ..Default::default()
        }
        .normalized()
        .validate()
        .is_err());
    }

    // 1.5 Geometry specs: format blank & all 3 bounds_size axes
    for blank_fmt in ["", "   ", "\u{3000}"] {
        let mut e = base.clone();
        e.geometry.as_mut().unwrap().format = blank_fmt.to_string();
        assert!(e.validate().is_err());
    }
    for ok_bounds in [[0.0, 0.0, 0.0], [-0.0, 1.5, 2.5]] {
        let mut e = base.clone();
        e.geometry.as_mut().unwrap().bounds_size = ok_bounds;
        assert!(e.validate().is_ok(), "bounds {ok_bounds:?} must be valid");
    }
    for axis in 0..3 {
        for bad_val in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -0.001] {
            let mut e = base.clone();
            e.geometry.as_mut().unwrap().bounds_size[axis] = bad_val;
            assert!(
                e.validate().is_err(),
                "bounds[{axis}] = {bad_val} must be rejected"
            );
        }
    }

    // 1.6 record_project_usage hygiene and dedup
    let mut usage_entry = base.clone();
    assert!(!usage_entry.record_project_usage("案件B\n", "2026-12-24T00:00:00Z"));
    assert!(!usage_entry.record_project_usage("\u{feff}案件B", "2026-12-24T00:00:00Z"));
    assert!(!usage_entry.record_project_usage("案件A", "2026-12-24T00:00:00Z"));
    assert!(!usage_entry.record_project_usage(" \u{3000}案件A ", "2026-12-24T00:00:00Z"));
    assert!(usage_entry.record_project_usage(" \u{3000}案件B ", "2026-12-24T00:00:00Z\r"));
    assert_eq!(usage_entry.used_in_projects, vec!["案件A", "案件B"]);
    assert_eq!(usage_entry.updated_at_iso, "2026-12-23T00:00:00Z");

    // 1.7 matches_query hygiene and boundaries
    assert!(base.matches_query(&AssetLibraryQuery {
        text: Some("精密　スピーカー".to_string()),
        tags: vec!["product".to_string(), "SPEAKER".to_string()],
        min_rating: Some(0),
        ..Default::default()
    }));
    assert!(base.matches_query(&AssetLibraryQuery {
        min_rating: Some(5),
        ..Default::default()
    }));
    assert!(!base.matches_query(&AssetLibraryQuery {
        min_rating: Some(6),
        ..Default::default()
    }));
    for bad_tag in ["\u{feff}", "\tspeaker\n", "speaker\u{2028}"] {
        assert!(!base.matches_query(&AssetLibraryQuery {
            tags: vec![bad_tag.to_string()],
            ..Default::default()
        }));
    }
    for bad_text in ["\u{2028}", "\u{feff}", "lamp\0", "スピーカー\u{2029}"] {
        assert!(!base.matches_query(&AssetLibraryQuery {
            text: Some(bad_text.to_string()),
            ..Default::default()
        }));
    }

    // 1.8 Kind detection, filename extraction, and deterministic tag normalization
    assert_eq!(
        AssetLibraryKind::from_filename("背景 #1.PNG"),
        Some(AssetLibraryKind::Image)
    );
    assert_eq!(
        AssetLibraryKind::from_filename("背景  #2.GLB"),
        Some(AssetLibraryKind::Model3d)
    );
    assert_eq!(AssetLibraryKind::from_filename("C:.png"), None);
    assert_eq!(AssetLibraryKind::from_filename("a.png\n"), None);
    assert_eq!(AssetLibraryKind::from_filename("\u{feff}a.png"), None);
    assert_eq!(
        AssetLibraryKind::from_str_loose("  \u{3000}MODEL_3D "),
        Some(AssetLibraryKind::Model3d)
    );
    assert_eq!(AssetLibraryKind::from_str_loose("\nimage\r"), None);
    assert_eq!(AssetLibraryKind::from_str_loose("\u{feff}image"), None);

    assert_eq!(
        extract_filename("dir/背景  #1.PNG").unwrap(),
        "背景  #1.PNG"
    );
    assert_eq!(
        extract_extension_lower("dir/背景  #1.PNG").as_deref(),
        Some("png")
    );
    for bad_path in [
        "",
        "   ",
        ".",
        "..",
        "dir/",
        "dir\\",
        "C:",
        "C:foo.obj",
        "C:.png",
        "dir/a.png\n",
        "\u{feff}a.png",
        "a\u{2028}.png",
    ] {
        assert!(
            extract_filename(bad_path).is_err(),
            "extract_filename must reject {bad_path:?}"
        );
    }

    let tags = normalize_tags(vec![
        " \u{3000}Speaker ".to_string(),
        "speaker".to_string(),
        " ".to_string(),
        "Lamp".to_string(),
        "LAMP".to_string(),
        "\u{3000}".to_string(),
    ]);
    assert_eq!(tags, vec!["Speaker", "Lamp"]);
}

#[test]
fn scenario_2_asset_library_path_hygiene_parsers_duplicates_and_serde() {
    // 2.1 validate_safe_rel_path & multibyte safety
    assert_eq!(validate_safe_rel_path("背景.png").unwrap(), "背景.png");
    assert_eq!(
        validate_safe_rel_path("日本語モデル.bin").unwrap(),
        "日本語モデル.bin"
    );
    assert_eq!(
        validate_safe_rel_path("textures/wood  #2.png").unwrap(),
        "textures/wood  #2.png"
    );
    for bad in [
        "",
        "   ",
        ".",
        "..",
        "../secret.png",
        "sub/../ok.png",
        "/etc/passwd",
        "\\Windows\\win.ini",
        "C:/Windows/win.ini",
        "C:foo",
        "C:.png",
        "data:image/png;base64,AA==",
        "DATA:text/plain,hi",
        "file:///etc/passwd",
        "ftp://example.com/a.bin",
        "http://example.com/a.png",
        "https://example.com/a.png",
        "./C:/Windows/win.ini",
        "./C:foo.png",
        "./data:image/png;base64,AA==",
        "./file:///etc/passwd",
        "a\0b.png",
        "a\nb.png",
        "\ra.png",
        "\ta.png",
        "\u{2028}a.png",
        "a\u{2029}.png",
        "\u{feff}a.png",
    ] {
        assert!(
            validate_safe_rel_path(bad).is_err(),
            "validate_safe_rel_path must reject {bad:?}"
        );
    }

    // join_safe_rel_dir validates base_rel_file as well
    assert_eq!(
        join_safe_rel_dir("sub/lamp.mtl", "textures/brass.png").unwrap(),
        "sub/textures/brass.png"
    );
    for bad_base in [
        "/foo.mtl",
        "C:foo.mtl",
        "C:/foo.mtl",
        "",
        ".",
        "..",
        "a\n/b.mtl",
    ] {
        assert!(
            join_safe_rel_dir(bad_base, "tex.png").is_err(),
            "join_safe_rel_dir must reject base {bad_base:?}"
        );
    }

    // 2.2 duplicate companion_rel_paths after normalization rejected
    let mut dup_comp = sample_entry();
    dup_comp.companion_rel_paths = vec!["asset/a.mtl".to_string(), "asset/./a.mtl".to_string()];
    assert!(dup_comp.validate().is_err());

    // 2.3 Wavefront / glTF parsing: leading single BOM, 2nd-line BOM & control rejection, non-finite options, percent-decode UTF-8
    let obj_bom = "\u{feff}mtllib prop #2.mtl\nv 0 0 0\n\u{feff}mtllib bad.mtl\nmtllib \u{2028}safe.mtl\nmtllib hero#1.mtl # comment\n";
    assert_eq!(
        extract_obj_companion_refs(obj_bom),
        vec!["prop #2.mtl", "hero#1.mtl"]
    );

    let mtl_bom = "\u{feff}map_Kd -o NaN ok.png\nmap_Pr -s inf ok2.png\nmap_Ks -t -inf ok3.png\nmap_Ka -o 1e999 ok4.png\nmap_d safe.png\u{2029}\nmap_ns \x0bsafe2.png\n\u{feff}map_Ke bad2.png\nmap_Bump wood  #2.PNG # bump\n";
    assert_eq!(
        extract_mtl_texture_refs(mtl_bom),
        vec![
            "NaN ok.png",
            "inf ok2.png",
            "-inf ok3.png",
            "1e999 ok4.png",
            "wood  #2.PNG"
        ]
    );

    let gltf_bom = r#"{
        "buffers": [
            {"uri": "背景.bin"},
            {"uri": "mesh%20%231.bin"},
            {"uri": "100%raw.bin"},
            {"uri": "a%0a%ff.bin"},
            {"uri": "data%3aimage/png%ff"},
            {"uri": "C%3a/Windows/%ff.png"},
            {"uri": "%ef%bb%bf%ff.png"},
            {"uri": "file%3a%2f%2f/etc/%ff"},
            {"uri": "file:///etc/passwd"},
            {"uri": "ftp://example.com/a.bin"},
            {"uri": "data%3aimage/png;base64,AA=="},
            {"uri": "C%3a/Windows/win.ini"},
            {"uri": "a%0ab.bin"},
            {"uri": "a%e2%80%a8b.bin"},
            {"uri": "%ef%bb%bfa.bin"},
            {"uri": "\u2028safe.bin"}
        ],
        "images": [
            {"uri": "背景.png"},
            {"uri": "../escape.png"}
        ]
    }"#;
    let gltf_with_leading_bom = format!("\u{feff}{gltf_bom}");
    assert_eq!(
        extract_gltf_companion_refs(&gltf_with_leading_bom),
        vec!["背景.bin", "mesh #1.bin", "100%raw.bin", "背景.png"]
    );

    // 2.4 serde roundtrip & legacy defaults
    let legacy_json = r#"{
        "id": "legacy_1",
        "title": "旧登録アセット",
        "kind": "image",
        "original_filename": "old.png",
        "stored_rel_path": "asset/old.png",
        "file_size_bytes": 128,
        "created_at_iso": "",
        "updated_at_iso": ""
    }"#;
    let legacy: AssetLibraryEntry = serde_json::from_str(legacy_json).expect("legacy deserialize");
    assert_eq!(legacy.recipe.rating, DEFAULT_ASSET_RATING);
    assert!(legacy.validate().is_ok());

    let full = sample_entry();
    let encoded = serde_json::to_string(&full).expect("serialize");
    let decoded: AssetLibraryEntry = serde_json::from_str(&encoded).expect("deserialize");
    assert_eq!(decoded, full);
}

#[test]
fn scenario_3_asset_links_path_hygiene_decode_bypasses_and_naming_safety() {
    // 3.1 Relative / resolve / portable with both-arg hygiene
    assert!(is_relative_reference("textures/背景.png"));
    assert!(!is_safe_portable_relative_path("../escape.png"));
    for poisoned in [
        "\u{feff}/etc/passwd",
        "\u{feff}C:\\Windows\\win.ini",
        "a\nb.png",
        "a\0b.png",
        "\u{2028}a.png",
        "a\u{2029}.png",
        "\u{0085}a.png",
    ] {
        assert!(
            !is_relative_reference(poisoned),
            "is_relative_reference must reject {poisoned:?}"
        );
        assert_eq!(resolve_reference(poisoned, "/proj"), poisoned);
        assert_eq!(portable_reference(poisoned, "/proj"), poisoned);
        assert!(!is_safe_portable_relative_path(poisoned));
    }
    // Second argument poisoned -> fail closed
    assert_eq!(resolve_reference("a/b.png", "/proj\n"), "a/b.png");
    assert_eq!(resolve_reference("a/b.png", "/proj\u{feff}"), "a/b.png");
    assert_eq!(
        portable_reference("/proj/a.png", "/proj\u{2028}"),
        "/proj/a.png"
    );

    // Multibyte UTF-8 filename safety (no panic on &[..5])
    assert_eq!(
        safe_relative_companion_subpath("背景.png"),
        Some("背景.png".to_string())
    );
    assert_eq!(
        safe_relative_companion_subpath("日本語モデル.gltf"),
        Some("日本語モデル.gltf".to_string())
    );
    // Backward-compatible contract difference vs Scenario 2.1: sub/../ok.png stays inside base dir
    assert_eq!(
        safe_relative_companion_subpath("sub/../ok.png"),
        Some("ok.png".to_string())
    );
    assert_eq!(
        safe_relative_companion_subpath("textures/wood  #2.png"),
        Some("textures/wood  #2.png".to_string())
    );

    // All decode bypasses rejected
    for bad_uri in [
        "../secret.mtl",
        "sub/../../secret.mtl",
        "/etc/passwd",
        "C%3A/Windows/win.ini",
        "C%3Afoo.png",
        "./C:/Windows/win.ini",
        "./C:foo.png",
        "./data:image/png;base64,AA==",
        "sub/../C:/Windows/win.ini",
        "sub/../C%3A/Windows/win.ini",
        "sub/../data%3aimage/png;base64,AA==",
        "%20data%3aimage/png;base64,AA==",
        "%20/etc/passwd",
        "%20C%3a/a.png",
        "%c2%85a.png",
        "file%3A%2F%2F/etc/passwd",
        "a%0Ab.png",
        "a%0a%ff.png",
        "a%E2%80%A8b.png",
        "%EF%BB%BFa.png",
        "data%3aimage/png%ff",
        "a\nb.png",
        "\u{2028}a.png",
        "\u{feff}a.png",
    ] {
        assert_eq!(
            safe_relative_companion_subpath(bad_uri),
            None,
            "safe_relative_companion_subpath must reject {bad_uri:?}"
        );
    }

    // 3.2 Naming helpers safety
    assert_eq!(assets_folder_name("動画案 A.2026"), "動画案 A.2026_assets");
    assert_eq!(assets_folder_name("../evil"), ".._evil_assets");
    assert_eq!(assets_folder_name("a/b\\c\n"), "a_b_c_assets");
    for fallback_stem in ["", "   ", ".", "..", "\n", "\u{feff}", "  \n  "] {
        assert_eq!(assets_folder_name(fallback_stem), "project_assets");
        assert_eq!(
            bundle_settings_manifest_filename(fallback_stem),
            format!("project.{PORTABLE_SETTINGS_MANIFEST_FILENAME}")
        );
    }
    assert_eq!(
        candidate_file_names("a/b.png").take(2).collect::<Vec<_>>(),
        vec!["a_b.png", "a_b_2.png"]
    );
    assert_eq!(
        candidate_file_names("photo.png\n")
            .take(2)
            .collect::<Vec<_>>(),
        vec!["photo.png", "photo_2.png"]
    );
    assert_eq!(
        candidate_file_names("photo.p\x00ng")
            .take(1)
            .collect::<Vec<_>>(),
        vec!["photo.png"]
    );
    assert_eq!(
        candidate_file_names("photo.png\u{feff}")
            .take(1)
            .collect::<Vec<_>>(),
        vec!["photo.png"]
    );
    assert_eq!(
        candidate_file_names("...").take(2).collect::<Vec<_>>(),
        vec!["asset", "asset_2"]
    );
    assert_eq!(
        candidate_file_names(" .png").take(1).collect::<Vec<_>>(),
        vec!["asset.png"]
    );
    assert_eq!(
        candidate_file_names("\n").take(1).collect::<Vec<_>>(),
        vec!["asset"]
    );
    assert_eq!(
        candidate_model_subdir_names("\u{feff}")
            .take(2)
            .collect::<Vec<_>>(),
        vec!["model", "model_2"]
    );
    assert_eq!(
        candidate_project_file_names("...")
            .take(2)
            .collect::<Vec<_>>(),
        vec!["project.sht", "project_2.sht"]
    );

    // 3.3 is_path_inside_or_equal both-arg checks & normalization
    assert!(!is_path_inside_or_equal(
        Path::new("/proj_2/a.png"),
        Path::new("/proj")
    ));
    assert!(is_path_inside_or_equal(
        Path::new("/proj/a/../b.png"),
        Path::new("/proj")
    ));
    assert!(!is_path_inside_or_equal(
        Path::new("/proj/a\n.png"),
        Path::new("/proj")
    ));
    assert!(!is_path_inside_or_equal(
        Path::new("/proj/a.png"),
        Path::new("/proj\u{feff}")
    ));
}

#[test]
fn scenario_4_asset_links_determinism_dedup_numeric_boundaries_bom_and_serde() {
    // 4.1 match_relink_candidate
    for bad_missing in [
        "",
        "/",
        "\\",
        "dir/.",
        "dir/..",
        "dir\n/a.png",
        "\u{feff}/a.png",
    ] {
        assert_eq!(
            match_relink_candidate(bad_missing, &[("/ok/a.png".to_string(), 10)], None),
            RelinkMatch::NotFound,
            "missing={bad_missing:?}"
        );
    }

    // Duplicate identical (path, size) does NOT become Ambiguous; poisoned candidate excluded
    let dup_candidates = vec![
        ("/dir/photo.png".to_string(), 42),
        ("/dir/photo.png".to_string(), 42),
        ("/bad\n/photo.png".to_string(), 42),
    ];
    assert_eq!(
        match_relink_candidate("/old/photo.png", &dup_candidates, Some(0)),
        RelinkMatch::Unique("/dir/photo.png".to_string())
    );
    assert_eq!(
        match_relink_candidate("/old/photo.png", &dup_candidates, Some(u64::MAX)),
        RelinkMatch::SizeMismatch {
            candidate: "/dir/photo.png".to_string(),
            expected: u64::MAX,
            actual: 42,
        }
    );

    // Deterministic Ambiguous order regardless of input order
    let order_a = vec![
        ("/z/photo.png".to_string(), 10),
        ("/a/photo.png".to_string(), 10),
    ];
    let order_b = vec![
        ("/a/photo.png".to_string(), 10),
        ("/z/photo.png".to_string(), 10),
    ];
    let expected_amb =
        RelinkMatch::Ambiguous(vec!["/a/photo.png".to_string(), "/z/photo.png".to_string()]);
    assert_eq!(
        match_relink_candidate("/old/photo.png", &order_a, None),
        expected_amb
    );
    assert_eq!(
        match_relink_candidate("/old/photo.png", &order_b, None),
        expected_amb
    );

    // Same path with conflicting sizes keeps both entries visible as Ambiguous
    let conflict = vec![
        ("/dir/photo.png".to_string(), 10),
        ("/dir/photo.png".to_string(), 20),
    ];
    assert_eq!(
        match_relink_candidate("/old/photo.png", &conflict, None),
        RelinkMatch::Ambiguous(vec![
            "/dir/photo.png".to_string(),
            "/dir/photo.png".to_string(),
        ])
    );

    // 4.2 group_asset_references: skips empty/space/BOM-only, preserves \u{feff}a.png & first-seen order
    let user = |id: &str| AssetUser {
        kind: AssetUserKind::Layer,
        id: id.to_string(),
        name: id.to_string(),
        track_id: None,
        compound_id: None,
        compound_name: None,
    };
    let grouped = group_asset_references([
        ("".to_string(), user("skip1")),
        ("   ".to_string(), user("skip2")),
        ("\u{feff}".to_string(), user("skip3")),
        ("\u{feff}   ".to_string(), user("skip4")),
        ("b.png".to_string(), user("u1")),
        ("\u{feff}a.png".to_string(), user("u2")),
        ("b.png".to_string(), user("u3")),
    ]);
    assert_eq!(grouped.len(), 2);
    assert_eq!(grouped[0].path, "b.png");
    assert_eq!(grouped[0].used_by.len(), 2);
    assert_eq!(grouped[1].path, "\u{feff}a.png");

    // remap_asset_paths counts only actual changes (identity remap returns 0)
    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "remap_check".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = created.document.id.clone();
    app.add_layer(
        &pid,
        "img".to_string(),
        LayerKind::Image,
        Some("/a.png".to_string()),
        "test",
    )
    .expect("add layer");
    let mut doc = app.get_project(&pid).unwrap().document;
    let mut identity_remap = AssetRemap::new();
    identity_remap.insert("/a.png".to_string(), "/a.png".to_string());
    assert_eq!(doc.remap_asset_paths(&identity_remap), 0);
    let mut real_remap = AssetRemap::new();
    real_remap.insert("/a.png".to_string(), "/b.png".to_string());
    assert_eq!(doc.remap_asset_paths(&real_remap), 1);

    // 4.3 compute_dedup_savings extreme boundaries
    for (naive, dedup, expected_saved) in [
        (0u64, 0u64, 0u64),
        (0, 100, 0),
        (100, 100, 0),
        (100, 200, 0),
        (u64::MAX, 0, u64::MAX),
        (u64::MAX, 1, u64::MAX - 1),
        (u64::MAX, u64::MAX, 0),
        (1, u64::MAX, 0),
    ] {
        let (saved, pct) = compute_dedup_savings(naive, dedup);
        assert_eq!(saved, expected_saved, "naive={naive} dedup={dedup}");
        assert!(pct.is_finite(), "pct must be finite: {pct}");
        assert!(
            (0.0..=100.0).contains(&pct),
            "pct out of bounds [0,100]: {pct}"
        );
    }

    // 4.4 BOM-prefixed docs + 2nd-line BOM & control rejection + invalid %XX rejection in glTF
    let obj_bytes =
        "\u{feff}mtllib prop #2.mtl\n\u{feff}mtllib bad.mtl\nmtllib \u{2028}bad2.mtl\n".as_bytes();
    assert_eq!(extract_obj_mtllib_uris(obj_bytes), vec!["prop #2.mtl"]);

    let mtl_bytes =
        "\u{feff}map_Kd -o NaN ok.png\nmap_Pr -s inf ok2.png\nmap_Ks -t -inf ok3.png\nmap_Ka -o 1e999 ok4.png\nmap_Bump -s 1 1 wood  #2.PNG\nmap_d \x0bbad.png\n\u{feff}map_Ke bad2.png\n"
            .as_bytes();
    assert_eq!(
        extract_mtl_texture_uris(mtl_bytes),
        vec![
            "NaN ok.png",
            "inf ok2.png",
            "-inf ok3.png",
            "1e999 ok4.png",
            "wood  #2.PNG"
        ]
    );

    let gltf_bytes = "\u{feff}{\"buffers\":[{\"uri\":\"背景.bin\"},{\"uri\":\"a%0a%ff.bin\"}],\"images\":[{\"uri\":\"%20data%3aimage/png;base64,AA==\"}]}"
        .as_bytes();
    assert_eq!(extract_gltf_companion_uris(gltf_bytes), vec!["背景.bin"]);

    // serde roundtrip for key public types
    let ref_item = AssetReference {
        path: "shared/背景.png".to_string(),
        used_by: vec![user("l1")],
    };
    assert_eq!(
        serde_json::from_str::<AssetReference>(&serde_json::to_string(&ref_item).unwrap()).unwrap(),
        ref_item
    );

    let relink_report = AssetRelinkReport {
        relinked: vec![AssetMove {
            from: "/old.png".to_string(),
            to: "/new.png".to_string(),
        }],
        ambiguous: Vec::new(),
        needs_confirmation: Vec::new(),
        still_missing: vec![ref_item.clone()],
    };
    assert_eq!(
        serde_json::from_str::<AssetRelinkReport>(&serde_json::to_string(&relink_report).unwrap())
            .unwrap(),
        relink_report
    );

    let manifest = PortableSettingsManifest {
        schema_version: 1,
        production_uid: Some("prod_1".to_string()),
        series_id: None,
        series_title: None,
        episode_id: None,
        shared_scope_id: None,
        adopted_versions: vec!["v1".to_string()],
        referenced_character_ids: vec!["char_1".to_string()],
        referenced_location_ids: Vec::new(),
        referenced_costume_ids: Vec::new(),
        cut_overrides: Vec::new(),
        usages: Vec::new(),
    };
    assert_eq!(
        serde_json::from_str::<PortableSettingsManifest>(
            &serde_json::to_string(&manifest).unwrap()
        )
        .unwrap(),
        manifest
    );

    let bundle_report = MultiProjectBundleReport {
        output_dir: "/out".to_string(),
        bundled_projects: Vec::new(),
        shared_assets_dir: "/out/shared_assets".to_string(),
        unique_shared_assets: 1,
        total_asset_references: 2,
        deduplicated_reference_count: 1,
        naive_individual_bytes: 200,
        deduplicated_shared_bytes: 100,
        dedup_saved_bytes: 100,
        dedup_saved_percent: 50.0,
        savings_kind: LOSSLESS_DEDUP_SAVINGS_KIND.to_string(),
        excluded_non_redistributable: Vec::new(),
        missing: Vec::new(),
        copied_assets: Vec::new(),
        reused_assets: Vec::new(),
    };
    assert_eq!(
        serde_json::from_str::<MultiProjectBundleReport>(
            &serde_json::to_string(&bundle_report).unwrap()
        )
        .unwrap(),
        bundle_report
    );
}
