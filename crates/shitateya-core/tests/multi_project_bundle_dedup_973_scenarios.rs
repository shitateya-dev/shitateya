//! 利用者シナリオ検証: 複数案の編集可能一式納品・共有素材重複排除・単体取り出し・再配布不可原本保護（#973 第 1 段階）

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use serde_json::Value;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::asset_links::{
    AssetLinkFlows, BundleProjectAssetInput,
};
use shitateya_core::features::project::application::ports::AssetFileStorePort;
use shitateya_core::features::project::domain::asset_links::{
    compute_dedup_savings, group_asset_references, AssetUser, AssetUserKind,
    MultiProjectBundleRequest, BUNDLE_MANIFESTS_DIR_NAME, LOSSLESS_DEDUP_SAVINGS_KIND,
    PORTABLE_SETTINGS_MANIFEST_FILENAME, SHARED_ASSETS_DIR_NAME,
};
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerKind, ProjectError, WorkspaceMode,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip,
};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_bundle_973_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp workspace");
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4], seed: u8) -> u64 {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create png parent");
    }
    let mut img = RgbaImage::new(width, height);
    for (x, y, px) in img.enumerate_pixels_mut() {
        let wobble = (((x.wrapping_mul(17) ^ y.wrapping_mul(31)) + u32::from(seed)) & 0x0f) as u8;
        *px = Rgba([
            rgba[0].saturating_add(wobble),
            rgba[1].saturating_sub(wobble / 2),
            rgba[2].saturating_add(wobble / 3),
            rgba[3],
        ]);
    }
    img.save(path).expect("save png");
    fs::metadata(path).expect("stat png").len()
}

fn dir_files_recursive(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

fn dir_total_bytes(dir: &Path) -> u64 {
    dir_files_recursive(dir)
        .into_iter()
        .map(|p| fs::metadata(p).expect("stat file").len())
        .sum()
}

fn collect_all_asset_strings(sht_json: &Value) -> Vec<String> {
    let mut paths = Vec::new();
    if let Some(layers) = sht_json["layers"].as_array() {
        for layer in layers {
            if let Some(p) = layer["source_path"].as_str() {
                paths.push(p.to_string());
            }
        }
    }
    if let Some(media) = sht_json["media_pool"].as_array() {
        for asset in media {
            if let Some(p) = asset["path"].as_str() {
                paths.push(p.to_string());
            }
        }
    }
    if let Some(tracks) = sht_json["timeline"]["tracks"].as_array() {
        for track in tracks {
            if let Some(clips) = track["clips"].as_array() {
                for clip in clips {
                    if let Some(p) = clip["source_path"].as_str() {
                        paths.push(p.to_string());
                    }
                }
            }
        }
    }
    if let Some(splits) = sht_json["timeline"]["audio_split_edits"].as_array() {
        for split in splits {
            if let Some(p) = split["audio_source_path"].as_str() {
                paths.push(p.to_string());
            }
        }
    }
    paths
}

fn write_minimal_gltf_with_bin(gltf_path: &Path, bin_path: &Path, seed: f32) {
    if let Some(parent) = gltf_path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    if let Some(parent) = bin_path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let bin_name = bin_path.file_name().unwrap().to_string_lossy();
    let vertices: [[f32; 3]; 3] = [[0.0, 0.0, 0.0], [1.0, 0.0, seed], [0.0, 1.0, 0.0]];
    let mut bin_bytes = Vec::with_capacity(36);
    for v in vertices {
        for c in v {
            bin_bytes.extend_from_slice(&c.to_le_bytes());
        }
    }
    fs::write(bin_path, &bin_bytes).unwrap();
    let gltf = format!(
        r#"{{
  "asset": {{"version": "2.0"}},
  "buffers": [{{"uri": "{bin_name}", "byteLength": 36}}],
  "bufferViews": [{{"buffer": 0, "byteOffset": 0, "byteLength": 36}}],
  "accessors": [{{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0,0,0], "max": [1,1,{}]}}],
  "meshes": [{{"primitives": [{{"attributes": {{"POSITION": 0}}}}]}}]
}}"#,
        seed.max(0.0)
    );
    fs::write(gltf_path, gltf).unwrap();
}

fn write_minimal_gltf_with_texture(gltf_path: &Path, bin_path: &Path, tex_path: &Path) {
    write_minimal_gltf_with_bin(gltf_path, bin_path, 0.0);
    let bin_name = bin_path.file_name().unwrap().to_string_lossy();
    let tex_name = tex_path.file_name().unwrap().to_string_lossy();
    let gltf = format!(
        r#"{{
  "asset": {{"version": "2.0"}},
  "buffers": [{{"uri": "{bin_name}", "byteLength": 36}}],
  "bufferViews": [{{"buffer": 0, "byteOffset": 0, "byteLength": 36}}],
  "accessors": [{{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0,0,0], "max": [1,1,0]}}],
  "images": [{{"uri": "{tex_name}"}}],
  "meshes": [{{"primitives": [{{"attributes": {{"POSITION": 0}}}}]}}]
}}"#
    );
    fs::write(gltf_path, gltf).unwrap();
}

fn assert_no_staging_leftovers(parent: &Path) {
    let leftovers: Vec<String> = fs::read_dir(parent)
        .expect("read parent dir")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| {
            name.contains(".shitateya-bundle-tmp-") || name.contains(".shitateya-extract-tmp-")
        })
        .collect();
    assert!(
        leftovers.is_empty(),
        "staging temp dirs must not remain in {}: {leftovers:?}",
        parent.display()
    );
}

fn make_photo_project(
    app: &ShitateyaApp,
    name: &str,
    sht_path: &Path,
    photos: &[(&str, &Path)],
    production_ctx_json: Option<Value>,
) -> String {
    if let Some(parent) = sht_path.parent() {
        fs::create_dir_all(parent).expect("create project parent");
    }
    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 30,
                background_hex: "#101418".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = created.document.id;
    let paths: Vec<String> = photos
        .iter()
        .map(|(_, p)| p.to_string_lossy().into_owned())
        .collect();
    app.add_media_assets(&pid, &paths, "test")
        .expect("add media assets");
    for (layer_name, path) in photos {
        app.add_layer(
            &pid,
            (*layer_name).to_string(),
            LayerKind::Image,
            Some(path.to_string_lossy().into_owned()),
            "test",
        )
        .expect("add image layer");
    }
    app.save_project_to_path(&pid, &sht_path.to_string_lossy())
        .expect("save project");
    if let Some(ctx_val) = production_ctx_json {
        let mut raw: Value = serde_json::from_str(&fs::read_to_string(sht_path).unwrap()).unwrap();
        raw["production_context"] = ctx_val;
        fs::write(sht_path, serde_json::to_string_pretty(&raw).unwrap()).unwrap();
    }
    pid
}

fn production_ctx(uid: &str, scope: &str, episode: &str) -> Value {
    serde_json::json!({
        "production_uid": uid,
        "deliverable_kind": "main",
        "series_id": format!("series_{scope}"),
        "series_title": format!("シリーズ {scope}"),
        "episode_id": episode,
        "episode_number": 1,
        "episode_order": 1,
        "episode_title": format!("案 {episode}"),
        "shared_scope_id": scope,
    })
}

#[test]
fn scenario_1_fifteen_variants_ten_photos_lossless_dedup_report_matches_real_bytes() {
    let ws = TempWorkspace::new("s1_15variants");
    let src_dir = ws.path("source_work");
    let alt_dir = ws.path("renamed_copies");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&alt_dir).unwrap();

    // #973: 背景 3・人物 3・手元 4 = 計 10 点の元写真
    let mut photos: Vec<PathBuf> = Vec::new();
    let mut sizes: Vec<u64> = Vec::new();
    let photo_specs = [
        ("bg_1.png", 64u32, 48u32, [30u8, 60, 120, 255], 1u8),
        ("bg_2.png", 72, 48, [45, 95, 70, 255], 2),
        ("bg_3.png", 80, 48, [110, 50, 55, 255], 3),
        ("person_1.png", 60, 60, [210, 170, 145, 255], 4),
        ("person_2.png", 66, 60, [195, 155, 130, 255], 5),
        ("person_3.png", 70, 60, [180, 140, 125, 255], 6),
        ("hand_1.png", 52, 52, [235, 195, 165, 255], 7),
        ("hand_2.png", 56, 52, [225, 185, 155, 255], 8),
        ("hand_3.png", 58, 52, [215, 175, 145, 255], 9),
        ("hand_4.png", 62, 52, [205, 165, 135, 255], 10),
    ];
    for (fname, w, h, rgba, seed) in photo_specs {
        let p = src_dir.join(fname);
        sizes.push(write_solid_png(&p, w, h, rgba, seed));
        photos.push(p);
    }

    // 同一バイト内容を別フォルダ・別ファイル名へ複製（内容一致重複排除の確認用）
    let renamed_bg1 = alt_dir.join("completely_different_bg_name.png");
    fs::copy(&photos[0], &renamed_bg1).unwrap();

    // 5 案 × 3 形式 = 15 作品、合計 46 個別参照（14 作品 × 3 点 + 1 作品 × 4 点 = 46）
    let variant_refs: [[usize; 3]; 15] = [
        [0, 3, 6],
        [0, 3, 6],
        [0, 3, 6],
        [1, 4, 7],
        [1, 4, 7],
        [1, 4, 7],
        [2, 5, 8],
        [2, 5, 8],
        [2, 5, 8],
        [0, 4, 9],
        [0, 4, 9],
        [1, 5, 6],
        [1, 5, 7],
        [2, 3, 8],
        [2, 4, 9],
    ];
    let extra_photo_for_v15 = 6usize;

    let app = ShitateyaApp::new();
    let mut sht_files = Vec::new();
    let mut original_sht_bytes = Vec::new();
    let mut expected_naive_bytes = 0u64;

    for (idx, indices) in variant_refs.iter().enumerate() {
        let mut chosen: Vec<(&str, &Path)> = indices
            .iter()
            .enumerate()
            .map(|(slot, &pidx)| {
                let p = if idx == 2 && slot == 0 {
                    renamed_bg1.as_path()
                } else {
                    photos[pidx].as_path()
                };
                expected_naive_bytes += sizes[pidx];
                let label = match slot {
                    0 => "背景",
                    1 => "人物",
                    _ => "手元",
                };
                (label, p)
            })
            .collect();
        if idx == 14 {
            chosen.push(("手元2", photos[extra_photo_for_v15].as_path()));
            expected_naive_bytes += sizes[extra_photo_for_v15];
        }
        let sht = src_dir.join(format!("ad_variant_{:02}.sht", idx + 1));
        let pid = make_photo_project(
            &app,
            &format!("広告案 {}", idx + 1),
            &sht,
            &chosen,
            Some(production_ctx(
                &format!("uid_{idx}"),
                &format!("scope_{idx}"),
                &format!("ep_{idx}"),
            )),
        );
        // 同一作品内の多重参照（レイヤー + タイムライン）は 1 件として数えられること
        if idx == 0 {
            app.set_workspace(&pid, WorkspaceMode::Timeline, "test")
                .unwrap();
            app.add_timeline_clip(
                &pid,
                "v1",
                TimelineClip {
                    id: "clip_dup_bg".to_string(),
                    name: "背景再参照".to_string(),
                    source_path: photos[0].to_string_lossy().into_owned(),
                    start_ms: 0,
                    duration_ms: 1000,
                    source_in_ms: 0,
                    transform: ClipTransform::default(),
                    adjustment: ClipColorAdjustment::default(),
                    transition_in: None,
                    keyframes: Vec::new(),
                    effects: Vec::new(),
                    volume_db: 0.0,
                    audio_gain_db: 0.0,
                    fade_in_ms: 0,
                    fade_out_ms: 0,
                    muted: false,
                    fit_mode: None,
                    start_frame: None,
                    duration_frames: None,
                    source_in_frame: None,
                },
                ClipPlacementMode::Exact,
                "test",
            )
            .unwrap();
            app.save_project_to_path(&pid, &sht.to_string_lossy())
                .unwrap();
            let mut raw: Value = serde_json::from_str(&fs::read_to_string(&sht).unwrap()).unwrap();
            raw["production_context"] = production_ctx("uid_0", "scope_0", "ep_0");
            fs::write(&sht, serde_json::to_string_pretty(&raw).unwrap()).unwrap();
        }
        original_sht_bytes.push(fs::read(&sht).unwrap());
        sht_files.push(sht.to_string_lossy().into_owned());
    }

    let expected_unique_bytes: u64 = sizes.iter().sum();
    let output_dir = ws.path("delivery_bundle");
    let report = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: sht_files.clone(),
            output_dir: output_dir.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: Vec::new(),
        })
        .expect("bundle 15 variants");

    assert_eq!(report.unique_shared_assets, 10);
    assert_eq!(report.total_asset_references, 46);
    assert_eq!(report.deduplicated_reference_count, 36);
    assert_eq!(report.naive_individual_bytes, expected_naive_bytes);
    assert_eq!(report.deduplicated_shared_bytes, expected_unique_bytes);
    assert_eq!(
        report.dedup_saved_bytes,
        expected_naive_bytes - expected_unique_bytes
    );
    assert_eq!(report.savings_kind, LOSSLESS_DEDUP_SAVINGS_KIND);
    assert!(report.missing.is_empty());
    assert!(report.excluded_non_redistributable.is_empty());
    assert_eq!(report.bundled_projects.len(), 15);

    let shared_dir = PathBuf::from(&report.shared_assets_dir);
    let actual_shared_files = dir_files_recursive(&shared_dir);
    assert_eq!(actual_shared_files.len(), 10);
    assert_eq!(dir_total_bytes(&shared_dir), expected_unique_bytes);

    // 各作品の生 JSON がすべて shared_assets/... 相対パスで、元フォルダパスを含まないこと
    for (idx, entry) in report.bundled_projects.iter().enumerate() {
        let raw = fs::read_to_string(&entry.bundled_project_path).unwrap();
        let json: Value = serde_json::from_str(&raw).unwrap();
        let refs = collect_all_asset_strings(&json);
        assert!(!refs.is_empty());
        for r in refs {
            assert!(
                r.starts_with(&format!("{SHARED_ASSETS_DIR_NAME}/")),
                "expected relative shared_assets/ reference in {}: {r}",
                entry.bundled_project_path
            );
        }
        // 各案の設定マニフェストが別ファイルで分離保存されていること
        let manifest_path = entry
            .settings_manifest_path
            .as_deref()
            .expect("settings manifest saved per variant");
        assert!(manifest_path.contains(BUNDLE_MANIFESTS_DIR_NAME));
        let manifest_json: Value =
            serde_json::from_str(&fs::read_to_string(manifest_path).unwrap()).unwrap();
        assert_eq!(manifest_json["shared_scope_id"], format!("scope_{idx}"));
    }

    // 元の .sht ファイルが一切書き換えられていないこと
    for (idx, sht) in sht_files.iter().enumerate() {
        assert_eq!(fs::read(sht).unwrap(), original_sht_bytes[idx]);
    }
    assert_no_staging_leftovers(&ws.root);

    // 0 バイト境界で NaN / 0 除算が起きないこと
    assert_eq!(compute_dedup_savings(0, 0), (0, 0.0));
}

#[test]
fn scenario_2_same_name_different_content_3d_companions_and_duplicate_project_stems() {
    let ws = TempWorkspace::new("s2_collisions");
    let app = ShitateyaApp::new();

    // 同名・別内容の hand.png
    let hand_a = ws.path("src_a/hand.png");
    let hand_b = ws.path("src_b/hand.png");
    write_solid_png(&hand_a, 32, 32, [240, 60, 60, 255], 11);
    write_solid_png(&hand_b, 48, 32, [40, 90, 240, 255], 22);
    let hand_a_bytes = fs::read(&hand_a).unwrap();
    let hand_b_bytes = fs::read(&hand_b).unwrap();
    assert_ne!(hand_a_bytes, hand_b_bytes);

    // 3D glTF: 本体同一だが付随 .bin 異内容（A/B）＋本体・付随とも全一致（E == A）
    let gltf_a = ws.path("src_a/models/cube.gltf");
    let bin_a = ws.path("src_a/models/mesh.bin");
    let gltf_b = ws.path("src_b/models/cube.gltf");
    let bin_b = ws.path("src_b/models/mesh.bin");
    let gltf_e = ws.path("src_e/models/cube.gltf");
    let bin_e = ws.path("src_e/models/mesh.bin");
    write_minimal_gltf_with_bin(&gltf_a, &bin_a, 0.5);
    write_minimal_gltf_with_bin(&gltf_b, &bin_b, 0.5);
    write_minimal_gltf_with_bin(&gltf_e, &bin_e, 0.5);
    let bin_a_bytes = fs::read(&bin_a).unwrap();
    let mut bin_b_bytes = bin_a_bytes.clone();
    bin_b_bytes[16..20].copy_from_slice(&2.5f32.to_le_bytes());
    fs::write(&bin_b, &bin_b_bytes).unwrap();

    // 同名・大文字小文字衝突・.json 同 stem 衝突
    let sht_a = ws.path("src_a/variant.sht");
    let sht_b = ws.path("src_b/variant.sht");
    let sht_c = ws.path("src_c/Variant.sht");
    let sht_e = ws.path("src_e/variant.json");
    make_photo_project(
        &app,
        "案A",
        &sht_a,
        &[("手元A", &hand_a), ("モデルA", &gltf_a)],
        None,
    );
    make_photo_project(
        &app,
        "案B",
        &sht_b,
        &[("手元B", &hand_b), ("モデルB", &gltf_b)],
        None,
    );
    make_photo_project(&app, "案C", &sht_c, &[("手元C", &hand_a)], None);
    make_photo_project(
        &app,
        "案E",
        &sht_e,
        &[("手元E", &hand_a), ("モデルE", &gltf_e)],
        None,
    );

    let bundle_dir = ws.path("bundle_out");
    let report = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                sht_a.to_string_lossy().into_owned(),
                sht_b.to_string_lossy().into_owned(),
                sht_c.to_string_lossy().into_owned(),
                sht_e.to_string_lossy().into_owned(),
            ],
            output_dir: bundle_dir.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: Vec::new(),
        })
        .expect("bundle colliding assets and stems");

    assert_eq!(report.bundled_projects.len(), 4);
    assert!(report.missing.is_empty());

    // 4 作品すべてのファイル名が重複せず .sht で保存されていること
    let bundled_names: Vec<String> = report
        .bundled_projects
        .iter()
        .map(|e| {
            Path::new(&e.bundled_project_path)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase()
        })
        .collect();
    let unique_names: std::collections::BTreeSet<_> = bundled_names.iter().collect();
    assert_eq!(
        unique_names.len(),
        4,
        "disambiguated names: {bundled_names:?}"
    );

    // 3D: hand 2点 + (gltf_a/bin_a) 2点 + (gltf_b/bin_b) 2点 = 6 点（案Eは案Aと完全共有！）
    assert_eq!(
        report.unique_shared_assets,
        6,
        "shared files: {:?}",
        dir_files_recursive(&bundle_dir.join(SHARED_ASSETS_DIR_NAME))
    );

    // 元フォルダを完全削除した後に開き直してバイト内容一致を確認（取り違えゼロ）
    for src in ["src_a", "src_b", "src_c", "src_e"] {
        fs::remove_dir_all(ws.path(src)).unwrap();
    }

    let reopen_app = ShitateyaApp::new();
    let a_snap = reopen_app
        .open_project_from_path(&report.bundled_projects[0].bundled_project_path, "test")
        .expect("reopen bundled A");
    let b_snap = reopen_app
        .open_project_from_path(&report.bundled_projects[1].bundled_project_path, "test")
        .expect("reopen bundled B");
    let e_snap = reopen_app
        .open_project_from_path(&report.bundled_projects[3].bundled_project_path, "test")
        .expect("reopen bundled E");

    assert!(reopen_app
        .list_missing_assets(&a_snap.document.id)
        .unwrap()
        .is_empty());
    assert!(reopen_app
        .list_missing_assets(&b_snap.document.id)
        .unwrap()
        .is_empty());
    assert!(reopen_app
        .list_missing_assets(&e_snap.document.id)
        .unwrap()
        .is_empty());

    assert_eq!(
        fs::read(a_snap.document.layers[0].source_path.as_deref().unwrap()).unwrap(),
        hand_a_bytes
    );
    assert_eq!(
        fs::read(b_snap.document.layers[0].source_path.as_deref().unwrap()).unwrap(),
        hand_b_bytes
    );

    let a_model_path = PathBuf::from(a_snap.document.layers[1].source_path.as_deref().unwrap());
    let b_model_path = PathBuf::from(b_snap.document.layers[1].source_path.as_deref().unwrap());
    let e_model_path = PathBuf::from(e_snap.document.layers[1].source_path.as_deref().unwrap());
    assert_eq!(
        fs::read(a_model_path.parent().unwrap().join("mesh.bin")).unwrap(),
        bin_a_bytes
    );
    assert_eq!(
        fs::read(b_model_path.parent().unwrap().join("mesh.bin")).unwrap(),
        bin_b_bytes
    );
    assert_eq!(
        fs::canonicalize(&a_model_path).unwrap(),
        fs::canonicalize(&e_model_path).unwrap(),
        "identical 3D model + companion must share the same bundled file"
    );
}

#[test]
fn scenario_3_isolated_open_render_parity_and_single_variant_replacement_isolation() {
    let ws = TempWorkspace::new("s3_isolation");
    let app = ShitateyaApp::new();
    let orig_dir = ws.path("original");
    let bg = orig_dir.join("bg.png");
    let hand_orig = orig_dir.join("hand.png");
    let hand_new = ws.path("replacement_hand.png");
    write_solid_png(&bg, 48, 48, [20, 40, 80, 255], 1);
    write_solid_png(&hand_orig, 48, 48, [220, 50, 50, 255], 2);
    write_solid_png(&hand_new, 48, 48, [40, 210, 80, 255], 3);

    let sht1 = orig_dir.join("plan_1.sht");
    let sht2 = orig_dir.join("plan_2.sht");
    let pid1 = make_photo_project(
        &app,
        "案1",
        &sht1,
        &[("背景", &bg), ("手元", &hand_orig)],
        None,
    );
    app.add_text_layer(
        &pid1,
        "見出し".to_string(),
        shitateya_core::features::project::domain::TextLayerSpec {
            text: "テスト見出し".to_string(),
            font_family: "Sans".to_string(),
            font_size: 16.0,
            color_hex: "#ffffff".to_string(),
            align: shitateya_core::features::project::domain::TextAlign::Center,
            line_height: 1.2,
            outline_color_hex: None,
            outline_width: 0.0,
        },
        "test",
    )
    .expect("add text layer");
    app.set_workspace(&pid1, WorkspaceMode::Timeline, "test")
        .unwrap();
    app.add_timeline_clip(
        &pid1,
        "v1",
        TimelineClip {
            id: "clip_bg".to_string(),
            name: "背景クリップ".to_string(),
            source_path: bg.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: 0.0,
            audio_gain_db: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            muted: false,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();
    app.save_project_to_path(&pid1, &sht1.to_string_lossy())
        .unwrap();

    let pid2 = make_photo_project(
        &app,
        "案2",
        &sht2,
        &[("背景", &bg), ("手元", &hand_orig)],
        None,
    );

    // 事前レンダリング（孤立環境で同一画素が得られる基準：Photo と Timeline 両方 + 案2基準）
    let pre_render = ws.path("pre_render.png");
    let pre_v2_render = ws.path("pre_v2_render.png");
    app.export_project_image(&pid1, &pre_render.to_string_lossy(), ImageExportFormat::Png)
        .expect("pre-bundle render");
    app.export_project_image(
        &pid2,
        &pre_v2_render.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("pre-bundle v2 render");
    let pre_pixels = image::open(&pre_render).unwrap().to_rgba8();
    let pre_v2_pixels = image::open(&pre_v2_render).unwrap().to_rgba8();
    let pre_tl_frame = app
        .render_timeline_frame(&pid1, 100, None)
        .expect("pre-bundle timeline frame");
    let pre_tl_pixels = image::load_from_memory(&pre_tl_frame.bytes)
        .unwrap()
        .to_rgba8();

    let bundle_dir = ws.path("portable_bundle");
    let report = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                sht1.to_string_lossy().into_owned(),
                sht2.to_string_lossy().into_owned(),
            ],
            output_dir: bundle_dir.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: Vec::new(),
        })
        .expect("bundle");

    // shared_assets/ 内の全バイトと案2 .sht 生バイトを記録
    let shared_snapshots: Vec<(PathBuf, Vec<u8>)> =
        dir_files_recursive(&bundle_dir.join(SHARED_ASSETS_DIR_NAME))
            .into_iter()
            .map(|p| {
                let b = fs::read(&p).unwrap();
                (p, b)
            })
            .collect();
    let v2_sht_before = fs::read(&report.bundled_projects[1].bundled_project_path).unwrap();

    // 元フォルダを完全削除
    fs::remove_dir_all(&orig_dir).unwrap();

    // 孤立環境で開き直し、レンダリング一致を確認
    let iso_app = ShitateyaApp::new();
    let iso_v1 = iso_app
        .open_project_from_path(&report.bundled_projects[0].bundled_project_path, "test")
        .expect("open isolated v1");
    let iso_v2 = iso_app
        .open_project_from_path(&report.bundled_projects[1].bundled_project_path, "test")
        .expect("open isolated v2");
    assert!(iso_app
        .list_missing_assets(&iso_v1.document.id)
        .unwrap()
        .is_empty());
    assert!(iso_app
        .list_missing_assets(&iso_v2.document.id)
        .unwrap()
        .is_empty());

    let post_render = ws.path("post_render.png");
    iso_app
        .export_project_image(
            &iso_v1.document.id,
            &post_render.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("isolated render");
    assert_eq!(image::open(&post_render).unwrap().to_rgba8(), pre_pixels);
    let post_tl_frame = iso_app
        .render_timeline_frame(&iso_v1.document.id, 100, None)
        .expect("isolated timeline frame");
    assert_eq!(
        image::load_from_memory(&post_tl_frame.bytes)
            .unwrap()
            .to_rgba8(),
        pre_tl_pixels
    );

    // 案1 の手元レイヤーだけを ShitateyaApp::relink_missing_assets で差し替えて保存（背景・文字・他案・shared_assets は不変）
    let bg_layer_id = iso_v1.document.layers[0].id.clone();
    let text_layer_id = iso_v1.document.layers[2].id.clone();
    let old_hand_path = iso_v1.document.layers[1].source_path.clone().unwrap();
    iso_app
        .relink_missing_assets(
            &iso_v1.document.id,
            &shitateya_core::features::project::domain::asset_links::AssetRelinkRequest {
                search_dir: None,
                replacements: vec![
                    shitateya_core::features::project::domain::asset_links::AssetMove {
                        from: old_hand_path.clone(),
                        to: hand_new.to_string_lossy().into_owned(),
                    },
                ],
            },
            "test",
        )
        .expect("replace hand asset via relink_missing_assets");

    let v1_after = iso_app
        .open_project_from_path(&report.bundled_projects[0].bundled_project_path, "test")
        .unwrap();
    assert_eq!(v1_after.document.layers[0].id, bg_layer_id);
    assert_eq!(v1_after.document.layers[2].id, text_layer_id);
    assert_eq!(
        v1_after.document.layers[2].text_spec.as_ref().unwrap().text,
        "テスト見出し"
    );
    assert_eq!(
        fs::canonicalize(v1_after.document.layers[1].source_path.as_deref().unwrap()).unwrap(),
        fs::canonicalize(&hand_new).unwrap()
    );
    assert_ne!(old_hand_path, hand_new.to_string_lossy());

    // shared_assets/ の全共有ファイルと案2の .sht・レンダリング画素は完全不変
    for (p, bytes) in shared_snapshots {
        assert_eq!(
            fs::read(&p).unwrap(),
            bytes,
            "shared asset changed: {}",
            p.display()
        );
    }
    assert_eq!(
        fs::read(&report.bundled_projects[1].bundled_project_path).unwrap(),
        v2_sht_before
    );
    let post_v2_render = ws.path("post_v2_render.png");
    iso_app
        .export_project_image(
            &iso_v2.document.id,
            &post_v2_render.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("post v2 render");
    assert_eq!(
        image::open(&post_v2_render).unwrap().to_rgba8(),
        pre_v2_pixels
    );
}

#[test]
fn scenario_4_extract_single_variant_with_3d_and_settings_manifest_then_delete_bundle() {
    let ws = TempWorkspace::new("s4_extract");
    let app = ShitateyaApp::new();
    let src = ws.path("src");
    let shared_bg = src.join("bg.png");
    let only_v1 = src.join("only_v1.png");
    let only_v2 = src.join("only_v2.png");
    let gltf_v1 = src.join("prop.gltf");
    let bin_v1 = src.join("prop.bin");
    write_solid_png(&shared_bg, 32, 32, [30, 30, 80, 255], 1);
    write_solid_png(&only_v1, 32, 32, [200, 100, 50, 255], 2);
    write_solid_png(&only_v2, 32, 32, [50, 200, 100, 255], 3);
    write_minimal_gltf_with_bin(&gltf_v1, &bin_v1, 0.25);

    // 衝突リネーム後の variant_2.sht から manifests/variant_2.settings_manifest.json を正しく引くことも検証
    let sht_v2_first = ws.path("dir_first/variant.sht");
    let sht_v1_second = ws.path("dir_second/variant.sht");
    make_photo_project(
        &app,
        "他案V2",
        &sht_v2_first,
        &[("背景", &shared_bg), ("V2専用", &only_v2)],
        Some(production_ctx("uid_v2", "scope_v2", "ep_v2")),
    );
    make_photo_project(
        &app,
        "抽出対象V1",
        &sht_v1_second,
        &[("背景", &shared_bg), ("V1専用", &only_v1), ("3D", &gltf_v1)],
        Some(production_ctx("uid_v1", "scope_v1", "ep_v1")),
    );

    let bundle_dir = ws.path("shared_bundle");
    let report = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                sht_v2_first.to_string_lossy().into_owned(),
                sht_v1_second.to_string_lossy().into_owned(),
            ],
            output_dir: bundle_dir.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: Vec::new(),
        })
        .expect("bundle");

    let target_bundled_sht = report.bundled_projects[1].bundled_project_path.clone();
    assert!(target_bundled_sht.ends_with("variant_2.sht"));
    let bundle_snapshot = dir_files_recursive(&bundle_dir)
        .into_iter()
        .map(|p| (p.clone(), fs::read(p).unwrap()))
        .collect::<Vec<_>>();

    let extracted_dir = ws.path("standalone_v1");
    let extracted = app
        .extract_bundle_project(&target_bundled_sht, &extracted_dir.to_string_lossy())
        .expect("extract single variant");

    // 元の共有素材一式は完全不変
    for (p, bytes) in bundle_snapshot {
        assert_eq!(fs::read(&p).unwrap(), bytes);
    }

    // 設定マニフェストは V1 のみ（V2 の scope_v2 は非混入）
    let manifest_path = extracted
        .settings_manifest_path
        .as_deref()
        .expect("extracted settings manifest");
    assert!(manifest_path.ends_with(PORTABLE_SETTINGS_MANIFEST_FILENAME));
    let manifest_json: Value =
        serde_json::from_str(&fs::read_to_string(manifest_path).unwrap()).unwrap();
    assert_eq!(manifest_json["shared_scope_id"], "scope_v1");

    // 他案専用ファイル only_v2.png が混入しないこと
    let extracted_asset_names: Vec<String> = dir_files_recursive(Path::new(&extracted.assets_dir))
        .into_iter()
        .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert!(extracted_asset_names.contains(&"bg.png".to_string()));
    assert!(extracted_asset_names.contains(&"only_v1.png".to_string()));
    assert!(extracted_asset_names.contains(&"prop.gltf".to_string()));
    assert!(extracted_asset_names.contains(&"prop.bin".to_string()));
    assert!(!extracted_asset_names.contains(&"only_v2.png".to_string()));

    // 生 JSON 内はすべて variant_2_assets/... 相対パス（shared_assets/ や絶対パスなし）
    let raw_extracted: Value =
        serde_json::from_str(&fs::read_to_string(&extracted.extracted_project_path).unwrap())
            .unwrap();
    for r in collect_all_asset_strings(&raw_extracted) {
        assert!(
            r.starts_with("variant_2_assets/"),
            "expected variant_2_assets/ relative path, got: {r}"
        );
    }

    // 共有素材一式を完全削除しても単独で欠損 0 件で開けること
    fs::remove_dir_all(&bundle_dir).unwrap();
    let solo_app = ShitateyaApp::new();
    let solo_snap = solo_app
        .open_project_from_path(&extracted.extracted_project_path, "test")
        .expect("open extracted standalone");
    assert!(solo_app
        .list_missing_assets(&solo_snap.document.id)
        .unwrap()
        .is_empty());
    assert_no_staging_leftovers(&ws.root);
}

#[test]
fn scenario_5_non_redistributable_original_guard_two_pass_and_extract() {
    let ws = TempWorkspace::new("s5_redistribution_guard");
    let app = ShitateyaApp::new();

    let public_img = ws.path("orig/public.png");
    let secret_img = ws.path("orig/secret.png");
    let secret_copy = ws.path("other_dir/copy_of_secret.png");
    let tex_secret = ws.path("orig/secret_tex.png");
    let model_with_secret_tex = ws.path("orig/hero.gltf");
    let model_bin = ws.path("orig/hero.bin");
    write_solid_png(&public_img, 32, 32, [40, 140, 200, 255], 1);
    write_solid_png(&secret_img, 40, 40, [200, 40, 140, 255], 2);
    fs::create_dir_all(secret_copy.parent().unwrap()).unwrap();
    fs::copy(&secret_img, &secret_copy).unwrap();
    write_solid_png(&tex_secret, 24, 24, [150, 120, 60, 255], 3);
    write_minimal_gltf_with_texture(&model_with_secret_tex, &model_bin, &tex_secret);

    // 作品 B（フラグなし・同一バイト別コピー）を先に渡す！
    let sht_b = ws.path("proj_b/variant_b.sht");
    make_photo_project(
        &app,
        "案B",
        &sht_b,
        &[("公開", &public_img), ("複製秘密", &secret_copy)],
        None,
    );

    // 作品 A（MediaAsset.redistributable = Some(false)）を後に渡す！
    let sht_a = ws.path("proj_a/variant_a.sht");
    make_photo_project(
        &app,
        "案A",
        &sht_a,
        &[("公開", &public_img), ("秘密原本", &secret_img)],
        None,
    );
    let mut json_a: Value = serde_json::from_str(&fs::read_to_string(&sht_a).unwrap()).unwrap();
    for asset in json_a["media_pool"].as_array_mut().unwrap() {
        if asset["path"]
            .as_str()
            .is_some_and(|p| p.ends_with("secret.png"))
        {
            asset["redistributable"] = Value::Bool(false);
        }
    }
    fs::write(&sht_a, serde_json::to_string_pretty(&json_a).unwrap()).unwrap();

    // 作品 C（付随テクスチャが明示除外された 3D モデル）
    let sht_c = ws.path("proj_c/variant_c.sht");
    make_photo_project(
        &app,
        "案C",
        &sht_c,
        &[("モデル", &model_with_secret_tex)],
        None,
    );

    let nonexistent_exclude = ws.path("orig/does_not_exist.png");
    let bundle_dir = ws.path("safe_bundle");
    let report = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                sht_b.to_string_lossy().into_owned(),
                sht_a.to_string_lossy().into_owned(),
                sht_c.to_string_lossy().into_owned(),
            ],
            output_dir: bundle_dir.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![
                tex_secret.to_string_lossy().into_owned(),
                nonexistent_exclude.to_string_lossy().into_owned(),
            ],
        })
        .expect("bundle with redistribution guard");

    // shared_assets/ には public.png のみ！（secret / copy / hero.gltf / secret_tex は一切なし）
    let shared_files = dir_files_recursive(&bundle_dir.join(SHARED_ASSETS_DIR_NAME));
    assert_eq!(shared_files.len(), 1, "shared_files: {shared_files:?}");
    assert_eq!(
        shared_files[0].file_name().unwrap().to_string_lossy(),
        "public.png"
    );
    assert!(!report.excluded_non_redistributable.is_empty());

    // 除外素材は集計から除かれ、実バイトと完全一致
    let public_bytes = fs::metadata(&public_img).unwrap().len();
    assert_eq!(report.unique_shared_assets, 1);
    assert_eq!(report.total_asset_references, 2);
    assert_eq!(report.naive_individual_bytes, public_bytes * 2);
    assert_eq!(report.deduplicated_shared_bytes, public_bytes);

    // 同梱後の 案A の .sht で redistributable: false が保持され、除外パスは shared_assets/ に書き換えられていない
    let bundled_a: Value = serde_json::from_str(
        &fs::read_to_string(&report.bundled_projects[1].bundled_project_path).unwrap(),
    )
    .unwrap();
    let secret_entry = bundled_a["media_pool"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| {
            a["path"]
                .as_str()
                .is_some_and(|p| p.ends_with("secret.png"))
        })
        .expect("secret entry preserved");
    assert_eq!(secret_entry["redistributable"], Value::Bool(false));
    assert!(
        !secret_entry["path"]
            .as_str()
            .unwrap()
            .starts_with("shared_assets/"),
        "excluded asset must not point into shared_assets/"
    );

    // 単体取り出しでも redistributable: false はコピーされずフラグが保持される
    let extracted_dir = ws.path("extracted_a");
    let extracted = app
        .extract_bundle_project(
            &report.bundled_projects[1].bundled_project_path,
            &extracted_dir.to_string_lossy(),
        )
        .expect("extract with guard");
    let extracted_files = dir_files_recursive(Path::new(&extracted.assets_dir));
    assert_eq!(extracted_files.len(), 1);
    assert_eq!(
        extracted_files[0].file_name().unwrap().to_string_lossy(),
        "public.png"
    );
    assert_eq!(extracted.excluded_non_redistributable.len(), 1);

    let extracted_a_json: Value =
        serde_json::from_str(&fs::read_to_string(&extracted.extracted_project_path).unwrap())
            .unwrap();
    let ext_secret = extracted_a_json["media_pool"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| {
            a["path"]
                .as_str()
                .is_some_and(|p| p.ends_with("secret.png"))
        })
        .expect("secret preserved in extracted");
    assert_eq!(ext_secret["redistributable"], Value::Bool(false));

    // 後方互換: redistributable 項目を持たない旧 .sht は None として開ける
    let legacy_snap = app
        .open_project_from_path(&report.bundled_projects[0].bundled_project_path, "test")
        .unwrap();
    assert_eq!(legacy_snap.document.media_pool[0].redistributable, None);

    // 追加検証: media_pool 未登録の相対参照レイヤーが制限原本を指す場合も除外＋絶対化され、
    // 3D モデル本体が redistributable: false の場合は付随 .bin もカスケード除外される
    let sht_d = ws.path("proj_d/variant_d.sht");
    let local_secret = ws.path("proj_d/local_secret.png");
    let model_restricted = ws.path("proj_d/restricted_model.gltf");
    let model_restricted_bin = ws.path("proj_d/restricted_model.bin");
    fs::create_dir_all(sht_d.parent().unwrap()).unwrap();
    fs::copy(&secret_img, &local_secret).unwrap();
    write_minimal_gltf_with_bin(&model_restricted, &model_restricted_bin, 0.75);
    make_photo_project(
        &app,
        "案D",
        &sht_d,
        &[("秘密相対", &local_secret), ("制限3D", &model_restricted)],
        None,
    );
    let mut json_d: Value = serde_json::from_str(&fs::read_to_string(&sht_d).unwrap()).unwrap();
    // 秘密相対レイヤーを相対パス化し media_pool から外す
    json_d["layers"][0]["source_path"] = Value::String("local_secret.png".to_string());
    json_d["media_pool"].as_array_mut().unwrap().retain(|a| {
        !a["path"]
            .as_str()
            .unwrap_or("")
            .ends_with("local_secret.png")
    });
    // 制限 3D モデル本体に redistributable: false を設定
    for asset in json_d["media_pool"].as_array_mut().unwrap() {
        if asset["path"]
            .as_str()
            .is_some_and(|p| p.ends_with("restricted_model.gltf"))
        {
            asset["redistributable"] = Value::Bool(false);
        }
    }
    fs::write(&sht_d, serde_json::to_string_pretty(&json_d).unwrap()).unwrap();

    let bundle_d = ws.path("safe_bundle_d");
    let report_d = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                sht_d.to_string_lossy().into_owned(),
                sht_a.to_string_lossy().into_owned(),
            ],
            output_dir: bundle_d.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .expect("bundle D with relative non-pool ref and restricted 3d model");
    let shared_d = dir_files_recursive(&bundle_d.join(SHARED_ASSETS_DIR_NAME));
    assert_eq!(shared_d.len(), 1, "only public.png allowed: {shared_d:?}");
    assert_eq!(
        shared_d[0].file_name().unwrap().to_string_lossy(),
        "public.png"
    );
    let bundled_d: Value = serde_json::from_str(
        &fs::read_to_string(&report_d.bundled_projects[0].bundled_project_path).unwrap(),
    )
    .unwrap();
    let rel_layer_after = bundled_d["layers"][0]["source_path"].as_str().unwrap();
    assert!(
        Path::new(rel_layer_after).is_absolute(),
        "excluded relative reference must be normalized to absolute path, got: {rel_layer_after}"
    );
    assert!(!rel_layer_after.starts_with("shared_assets/"));
}

#[test]
fn scenario_6_atomic_staging_validation_missing_assets_and_rollback() {
    let ws = TempWorkspace::new("s6_atomic");
    let app = ShitateyaApp::new();
    let img = ws.path("src/ok.png");
    let missing_img = ws.path("src/gone.png");
    write_solid_png(&img, 24, 24, [10, 200, 120, 255], 1);
    write_solid_png(&missing_img, 24, 24, [200, 20, 20, 255], 2);

    let sht = ws.path("src/valid.sht");
    make_photo_project(
        &app,
        "有効",
        &sht,
        &[("OK", &img), ("欠損予定", &missing_img)],
        None,
    );
    fs::remove_file(&missing_img).unwrap();

    // 1. 空配列拒否
    assert!(app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![],
            output_dir: ws.path("empty_in").to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .is_err());

    // 2. 既存非空ディレクトリは拒否され、既存内容がバイト単位で無傷
    let non_empty = ws.path("non_empty");
    fs::create_dir_all(&non_empty).unwrap();
    let keep_file = non_empty.join("important.txt");
    fs::write(&keep_file, b"DO NOT TOUCH").unwrap();
    assert!(app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![sht.to_string_lossy().into_owned()],
            output_dir: non_empty.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .is_err());
    assert_eq!(fs::read(&keep_file).unwrap(), b"DO NOT TOUCH");

    // 3. 既存通常ファイルも拒否され無傷
    let reg_file = ws.path("existing_file.txt");
    fs::write(&reg_file, b"FILE KEEP").unwrap();
    assert!(app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![sht.to_string_lossy().into_owned()],
            output_dir: reg_file.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .is_err());
    assert_eq!(fs::read(&reg_file).unwrap(), b"FILE KEEP");

    // 4. 既存空ディレクトリには正常にバンドルでき、欠損素材は架空の shared_assets/ に書き換えられない
    let empty_target = ws.path("empty_target");
    fs::create_dir_all(&empty_target).unwrap();
    let report = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                sht.to_string_lossy().into_owned(),
                sht.to_string_lossy().into_owned(), // 重複入力は1作品として扱う
            ],
            output_dir: empty_target.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .expect("bundle into empty dir with missing asset");
    assert_eq!(report.bundled_projects.len(), 1);
    assert_eq!(report.missing.len(), 1);
    assert_eq!(report.unique_shared_assets, 1);

    let bundled_json: Value = serde_json::from_str(
        &fs::read_to_string(&report.bundled_projects[0].bundled_project_path).unwrap(),
    )
    .unwrap();
    let refs = collect_all_asset_strings(&bundled_json);
    assert!(refs.iter().any(|r| r == "shared_assets/ok.png"));
    assert!(refs.iter().all(|r| !r.contains("shared_assets/gone.png")));

    // 5. extract 先がバンドル内サブフォルダ・shared_assets/ 内・バンドル自身・バンドル外 .sht なら拒否
    assert!(app
        .extract_bundle_project(
            &report.bundled_projects[0].bundled_project_path,
            &empty_target.join(SHARED_ASSETS_DIR_NAME).to_string_lossy()
        )
        .is_err());
    assert!(app
        .extract_bundle_project(
            &report.bundled_projects[0].bundled_project_path,
            &empty_target.to_string_lossy()
        )
        .is_err());
    assert!(app
        .extract_bundle_project(
            &report.bundled_projects[0].bundled_project_path,
            &empty_target.join("sub_extract").to_string_lossy()
        )
        .is_err());
    assert!(app
        .extract_bundle_project(
            &sht.to_string_lossy(),
            &ws.path("non_bundle_out").to_string_lossy()
        )
        .is_err());

    // 5b. 破損 .sht・不在 .sht・シンボリックリンク経由重複 .sht 入力
    let corrupt_sht = ws.path("corrupt.sht");
    fs::write(&corrupt_sht, b"{not json").unwrap();
    assert!(app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![corrupt_sht.to_string_lossy().into_owned()],
            output_dir: ws.path("corrupt_out").to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .is_err());
    assert!(app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![ws.path("no_such.sht").to_string_lossy().into_owned()],
            output_dir: ws.path("nosuch_out").to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .is_err());
    #[cfg(unix)]
    {
        let symlink_sht = ws.path("src/valid_link.sht");
        std::os::unix::fs::symlink(&sht, &symlink_sht).unwrap();
        let sym_report = app
            .bundle_projects(&MultiProjectBundleRequest {
                project_files: vec![
                    sht.to_string_lossy().into_owned(),
                    symlink_sht.to_string_lossy().into_owned(),
                ],
                output_dir: ws.path("sym_bundle").to_string_lossy().into_owned(),
                excluded_non_redistributable_paths: vec![],
            })
            .expect("dedup symlinked duplicate project input");
        assert_eq!(sym_report.bundled_projects.len(), 1);
    }

    // 5c. ケース違い同内容 3D 二重計上防止 & ケース違い異内容フラット素材衝突回避
    let gltf_upper = ws.path("case_a/Cube.gltf");
    let bin_lower = ws.path("case_a/mesh.bin");
    let gltf_lower = ws.path("case_b/cube.gltf");
    let bin_upper = ws.path("case_b/Mesh.bin");
    write_minimal_gltf_with_bin(&gltf_upper, &bin_lower, 0.5);
    write_minimal_gltf_with_bin(&gltf_lower, &bin_upper, 0.5);
    // 両 gltf が参照する URI が同一になるよう内容を合わせる（実 FS 上は Cube/cube, mesh/Mesh）
    let gltf_body = fs::read_to_string(&gltf_upper).unwrap();
    fs::write(&gltf_lower, &gltf_body).unwrap();
    let flat_upper = ws.path("case_a/Hand.png");
    let flat_lower = ws.path("case_b/hand.png");
    write_solid_png(&flat_upper, 16, 16, [255, 20, 20, 255], 5);
    write_solid_png(&flat_lower, 20, 16, [20, 20, 255, 255], 6);
    let case_sht_a = ws.path("case_a/ca.sht");
    let case_sht_b = ws.path("case_b/cb.sht");
    make_photo_project(
        &app,
        "CaseA",
        &case_sht_a,
        &[("M", &gltf_upper), ("H", &flat_upper)],
        None,
    );
    make_photo_project(
        &app,
        "CaseB",
        &case_sht_b,
        &[("M", &gltf_lower), ("H", &flat_lower)],
        None,
    );
    let case_out = ws.path("case_bundle");
    let case_rep = app
        .bundle_projects(&MultiProjectBundleRequest {
            project_files: vec![
                case_sht_a.to_string_lossy().into_owned(),
                case_sht_b.to_string_lossy().into_owned(),
            ],
            output_dir: case_out.to_string_lossy().into_owned(),
            excluded_non_redistributable_paths: vec![],
        })
        .expect("case collision bundle");
    let case_actual_files = dir_files_recursive(&case_out.join(SHARED_ASSETS_DIR_NAME));
    assert_eq!(
        case_rep.unique_shared_assets as usize,
        case_actual_files.len()
    );
    assert_eq!(
        case_rep.deduplicated_shared_bytes,
        dir_total_bytes(&case_out.join(SHARED_ASSETS_DIR_NAME))
    );

    // 6. 有効な shared_assets/ を持つバンドル内の ../ トラバーサル参照を拒否
    let traversal_sht = ws.path("evil_bundle/evil.sht");
    fs::create_dir_all(ws.path("evil_bundle").join(SHARED_ASSETS_DIR_NAME)).unwrap();
    let mut evil_json = bundled_json;
    evil_json["layers"][0]["source_path"] = Value::String("../../etc/passwd".to_string());
    fs::write(
        &traversal_sht,
        serde_json::to_string_pretty(&evil_json).unwrap(),
    )
    .unwrap();
    assert!(app
        .extract_bundle_project(
            &traversal_sht.to_string_lossy(),
            &ws.path("evil_out").to_string_lossy()
        )
        .is_err());

    // 6b. ShitateyaApp::bundle_projects での実ファイルコピー失敗時ロールバック＆残骸 0 件
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let is_root = fs::metadata("/").is_ok()
            && std::process::Command::new("id")
                .arg("-u")
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .is_some_and(|s| s.trim() == "0");
        if !is_root {
            let locked_img = ws.path("locked_src/secret_unreadable.png");
            write_solid_png(&locked_img, 16, 16, [100, 100, 100, 255], 7);
            let locked_sht = ws.path("locked_src/locked.sht");
            make_photo_project(&app, "Locked", &locked_sht, &[("L", &locked_img)], None);
            let mut perms = fs::metadata(&locked_img).unwrap().permissions();
            perms.set_mode(0o000);
            fs::set_permissions(&locked_img, perms).unwrap();
            let rollback_target = ws.path("rollback_out");
            let rb_res = app.bundle_projects(&MultiProjectBundleRequest {
                project_files: vec![locked_sht.to_string_lossy().into_owned()],
                output_dir: rollback_target.to_string_lossy().into_owned(),
                excluded_non_redistributable_paths: vec![],
            });
            // cleanup permission before drop
            let mut restore = fs::metadata(&locked_img).unwrap().permissions();
            restore.set_mode(0o644);
            fs::set_permissions(&locked_img, restore).unwrap();
            assert!(
                rb_res.is_err(),
                "unreadable asset must fail bundle_projects"
            );
            assert!(
                !rollback_target.exists(),
                "failed bundle must not create output_dir"
            );
            assert_no_staging_leftovers(&ws.root);
        }
    }

    // 7. 途中コピー失敗が起きたらエラーを返す（ロールバック契約）
    struct FailingCopyStore;
    impl AssetFileStorePort for FailingCopyStore {
        fn absolute_path(&self, path: &str) -> Result<String, ProjectError> {
            Ok(fs::canonicalize(path)
                .unwrap_or_else(|_| PathBuf::from(path))
                .to_string_lossy()
                .into_owned())
        }
        fn is_file(&self, path: &str) -> bool {
            Path::new(path).is_file()
        }
        fn file_size(&self, path: &str) -> Option<u64> {
            fs::metadata(path).ok().map(|m| m.len())
        }
        fn same_content(&self, left: &str, right: &str) -> Result<bool, ProjectError> {
            Ok(fs::read(left).unwrap_or_default() == fs::read(right).unwrap_or_default())
        }
        fn copy_file(&self, _from: &str, _to: &str) -> Result<(), ProjectError> {
            Err(ProjectError::Storage("simulated disk full".to_string()))
        }
        fn read_bytes(&self, path: &str) -> Result<Vec<u8>, ProjectError> {
            fs::read(path).map_err(|e| ProjectError::Storage(e.to_string()))
        }
        fn list_files(
            &self,
            _dir: &str,
            _limit: usize,
        ) -> Result<Vec<(String, u64)>, ProjectError> {
            Ok(Vec::new())
        }
    }

    let failing_store = FailingCopyStore;
    let flows = AssetLinkFlows::new(&failing_store);
    let fail_res = flows.bundle_projects_shared(
        &ws.path("fail_shared").to_string_lossy(),
        &[BundleProjectAssetInput {
            source_path: sht.to_string_lossy().into_owned(),
            references: group_asset_references([(
                img.to_string_lossy().into_owned(),
                AssetUser {
                    kind: AssetUserKind::Layer,
                    id: "l1".to_string(),
                    name: "OK".to_string(),
                    track_id: None,
                    compound_id: None,
                    compound_name: None,
                },
            )]),
            marked_non_redistributable: Vec::new(),
        }],
        &[],
    );
    assert!(fail_res.is_err());

    assert_no_staging_leftovers(&ws.root);
}
