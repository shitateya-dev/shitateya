//! 利用者シナリオ: シリーズの各話・本編と予告を見分けて再開し、話順変更や改名でも
//! 中身と所属を崩さず単発動画もそのまま扱える（Issue #506）
//!
//! 正本は `docs/system/scenarios/series-episodes-management.md`。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::production::{
    can_share_settings_between, is_standalone_production, ProductionDeliverableKind,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{SubtitleCue, TrackKind};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue506_core_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn new_isolated_app(root: &ScratchDir) -> ShitateyaApp {
    ShitateyaApp::with_in_memory_presets().with_project_hub_paths(
        Some(root.path("config/project_hub.json")),
        Some(root.path("default_projects")),
    )
}

#[allow(clippy::too_many_arguments)]
fn create_distinct_work(
    app: &ShitateyaApp,
    title: &str,
    marker_layer_name: &str,
    marker_fill_hex: &str,
    subtitle_text: &str,
    series_id: Option<&str>,
    episode_id: Option<&str>,
    deliverable_kind: ProductionDeliverableKind,
    share_series_settings: bool,
    save_path: &Path,
) -> String {
    let created = app
        .create_project(
            title.to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;

    app.add_solid_fill_layer(
        &pid,
        marker_layer_name.to_string(),
        marker_fill_hex.to_string(),
        "gui",
    )
    .expect("add distinct marker layer");

    let subtitle_track = app
        .add_timeline_track(
            &pid,
            "sub_01".to_string(),
            "字幕".to_string(),
            TrackKind::Subtitle,
            "gui",
        )
        .expect("add subtitle track");
    let track_id = subtitle_track
        .tracks
        .last()
        .expect("subtitle track exists")
        .id
        .clone();
    app.upsert_subtitle_cue(
        &pid,
        &track_id,
        SubtitleCue {
            id: "cue_001".to_string(),
            start_ms: 0,
            end_ms: 3_000,
            text: subtitle_text.to_string(),
            style: Default::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add distinct subtitle cue");

    if series_id.is_some() {
        app.assign_project_production(
            &pid,
            series_id,
            episode_id,
            deliverable_kind,
            share_series_settings,
            "gui",
        )
        .expect("assign series production context");
    }

    let saved = app
        .save_project_to_path(&pid, &save_path.to_string_lossy())
        .expect("save work");
    saved.file_path.expect("saved file path")
}

#[test]
fn scenario_1_distinguish_same_title_main_trailer_episodes_and_standalone_then_resume() {
    let root = ScratchDir::new("same_title_distinguish");
    let app = new_isolated_app(&root);

    let (series_a, _) = app
        .create_series("シリーズA・星屑工房")
        .expect("create series A");
    let (ep1, _) = app
        .add_series_episode(&series_a.id, "旅立ちの朝", Some(1))
        .expect("add ep1");
    let (ep2, _) = app
        .add_series_episode(&series_a.id, "工房の灯り", Some(2))
        .expect("add ep2");

    let default_dir = PathBuf::from(app.default_projects_dir().expect("default dir"));
    // すべて同じ題名「春の新作」で保存する
    let ep1_main_path = default_dir.join("series-a/ep1-main.sht");
    let ep1_trailer_path = default_dir.join("series-a/ep1-trailer.sht");
    let ep2_main_path = default_dir.join("series-a/ep2-main.sht");
    let standalone_ad_path = default_dir.join("client-ads/spring-ad.sht");

    create_distinct_work(
        &app,
        "春の新作",
        "EP1本編固有レイヤー",
        "#1d4ed8",
        "第1話本編の冒頭ナレーション",
        Some(&series_a.id),
        Some(&ep1.id),
        ProductionDeliverableKind::Main,
        true,
        &ep1_main_path,
    );
    create_distinct_work(
        &app,
        "春の新作",
        "EP1予告固有レイヤー",
        "#d97706",
        "第1話予告：次回お楽しみに",
        Some(&series_a.id),
        Some(&ep1.id),
        ProductionDeliverableKind::Trailer,
        true,
        &ep1_trailer_path,
    );
    create_distinct_work(
        &app,
        "春の新作",
        "EP2本編固有レイヤー",
        "#059669",
        "第2話本編の冒頭ナレーション",
        Some(&series_a.id),
        Some(&ep2.id),
        ProductionDeliverableKind::Main,
        true,
        &ep2_main_path,
    );
    // 単発クライアント広告はシリーズ未登録のまま保存
    create_distinct_work(
        &app,
        "春の新作",
        "単発広告固有レイヤー",
        "#7c3aed",
        "単発クライアントCMキャッチコピー",
        None,
        None,
        ProductionDeliverableKind::Standalone,
        false,
        &standalone_ad_path,
    );

    // プロジェクトハブで 4 件すべてが発見され、同名でも明確に区別できる
    let hub = app.get_project_hub().expect("get hub");
    assert_eq!(hub.projects.len(), 4);
    assert_eq!(hub.series.len(), 1);
    assert!(hub.projects.iter().all(|p| p.title == "春の新作"));

    let found_ep1_main = hub
        .projects
        .iter()
        .find(|p| {
            p.production_context.as_ref().is_some_and(|ctx| {
                ctx.series_id.as_deref() == Some(series_a.id.as_str())
                    && ctx.episode_id.as_deref() == Some(ep1.id.as_str())
                    && ctx.deliverable_kind == ProductionDeliverableKind::Main
            })
        })
        .expect("ep1 main found");

    let found_ep1_trailer = hub
        .projects
        .iter()
        .find(|p| {
            p.production_context.as_ref().is_some_and(|ctx| {
                ctx.series_id.as_deref() == Some(series_a.id.as_str())
                    && ctx.episode_id.as_deref() == Some(ep1.id.as_str())
                    && ctx.deliverable_kind == ProductionDeliverableKind::Trailer
            })
        })
        .expect("ep1 trailer found");

    let found_ep2_main = hub
        .projects
        .iter()
        .find(|p| {
            p.production_context.as_ref().is_some_and(|ctx| {
                ctx.series_id.as_deref() == Some(series_a.id.as_str())
                    && ctx.episode_id.as_deref() == Some(ep2.id.as_str())
                    && ctx.deliverable_kind == ProductionDeliverableKind::Main
            })
        })
        .expect("ep2 main found");

    let found_standalone = hub
        .projects
        .iter()
        .find(|p| is_standalone_production(p.production_context.as_ref()))
        .expect("standalone ad found");

    // 3 つのシリーズ作品には互いに異なる不変の production_uid が付与されている
    let uid1 = &found_ep1_main
        .production_context
        .as_ref()
        .unwrap()
        .production_uid;
    let uid2 = &found_ep1_trailer
        .production_context
        .as_ref()
        .unwrap()
        .production_uid;
    let uid3 = &found_ep2_main
        .production_context
        .as_ref()
        .unwrap()
        .production_uid;
    assert_ne!(uid1, uid2);
    assert_ne!(uid1, uid3);
    assert_ne!(uid2, uid3);
    assert!(found_standalone.production_context.is_none());

    // 選んだ話（第1話 予告）を指定してそのまま作業を再開できる
    let reopened = app
        .open_project_from_path(&found_ep1_trailer.path, "gui")
        .expect("reopen ep1 trailer");
    assert_eq!(reopened.document.layers[0].name, "EP1予告固有レイヤー");
    let reopened_ctx = reopened
        .document
        .production_context
        .as_ref()
        .expect("production context preserved");
    assert_eq!(
        reopened_ctx.deliverable_kind,
        ProductionDeliverableKind::Trailer
    );
    assert_eq!(reopened_ctx.episode_number, Some(1));
    assert_eq!(reopened_ctx.episode_title.as_deref(), Some("旅立ちの朝"));

    let tl = app
        .get_timeline(&reopened.document.id)
        .expect("reopened timeline");
    let all_cues: Vec<&str> = tl
        .tracks
        .iter()
        .flat_map(|t| t.subtitle_cues.iter().map(|c| c.text.as_str()))
        .collect();
    assert_eq!(all_cues, vec!["第1話予告：次回お楽しみに"]);
}

#[test]
fn scenario_2_reorder_and_rename_preserve_episode_content_membership_and_isolate_other_cases() {
    let root = ScratchDir::new("reorder_rename_isolation");
    let app = new_isolated_app(&root);

    let (series_a, _) = app.create_series("シリーズA").expect("create series A");
    let (ep1, _) = app
        .add_series_episode(&series_a.id, "旧・第1話タイトル", Some(1))
        .expect("add ep1");
    let (ep2, _) = app
        .add_series_episode(&series_a.id, "旧・第2話タイトル", Some(2))
        .expect("add ep2");

    // 別案件のシリーズB も並行して存在
    let (series_b, _) = app
        .create_series("シリーズB・別案件")
        .expect("create series B");
    let (ep_b1, _) = app
        .add_series_episode(&series_b.id, "シリーズB第1話", Some(1))
        .expect("add series B ep1");

    let default_dir = PathBuf::from(app.default_projects_dir().expect("default dir"));
    let path_a_ep1_main = default_dir.join("a/work_one.sht");
    let path_a_ep1_trailer = default_dir.join("a/work_one_trailer.sht");
    let path_a_ep2_main = default_dir.join("a/work_two.sht");
    let path_b_ep1 = default_dir.join("b/client_b_ep1.sht");
    let path_standalone = default_dir.join("standalone/spot_ad.sht");

    create_distinct_work(
        &app,
        "仮題A",
        "中身_旧EP1_本編",
        "#112233",
        "セリフ_旧EP1_本編",
        Some(&series_a.id),
        Some(&ep1.id),
        ProductionDeliverableKind::Main,
        true,
        &path_a_ep1_main,
    );
    create_distinct_work(
        &app,
        "仮題A",
        "中身_旧EP1_予告",
        "#223344",
        "セリフ_旧EP1_予告",
        Some(&series_a.id),
        Some(&ep1.id),
        ProductionDeliverableKind::Trailer,
        true,
        &path_a_ep1_trailer,
    );
    create_distinct_work(
        &app,
        "仮題A",
        "中身_旧EP2_本編",
        "#334455",
        "セリフ_旧EP2_本編",
        Some(&series_a.id),
        Some(&ep2.id),
        ProductionDeliverableKind::Main,
        true,
        &path_a_ep2_main,
    );
    create_distinct_work(
        &app,
        "仮題A",
        "中身_シリーズB_第1話",
        "#445566",
        "セリフ_シリーズB_第1話",
        Some(&series_b.id),
        Some(&ep_b1.id),
        ProductionDeliverableKind::Main,
        true,
        &path_b_ep1,
    );
    create_distinct_work(
        &app,
        "仮題A",
        "中身_単発広告",
        "#556677",
        "セリフ_単発広告",
        None,
        None,
        ProductionDeliverableKind::Standalone,
        false,
        &path_standalone,
    );

    let before_hub = app.get_project_hub().expect("hub before reorder");
    let uid_old_ep1_main = before_hub
        .projects
        .iter()
        .find(|p| p.path == path_a_ep1_main.to_string_lossy())
        .unwrap()
        .production_context
        .as_ref()
        .unwrap()
        .production_uid
        .clone();
    let uid_old_ep2_main = before_hub
        .projects
        .iter()
        .find(|p| p.path == path_a_ep2_main.to_string_lossy())
        .unwrap()
        .production_context
        .as_ref()
        .unwrap()
        .production_uid
        .clone();

    // 話順を入れ替え（旧ep2 -> 新第1話、旧ep1 -> 新第2話）＋ 話タイトルとシリーズ名を改名
    app.reorder_series_episodes(&series_a.id, &[ep2.id.clone(), ep1.id.clone()])
        .expect("reorder episodes");
    app.rename_series_episode(&series_a.id, &ep2.id, "改名後・冒頭エピソード")
        .expect("rename ep2");
    app.rename_series_episode(&series_a.id, &ep1.id, "改名後・後編エピソード")
        .expect("rename ep1");
    app.rename_series(&series_a.id, "シリーズA・改訂版")
        .expect("rename series A");

    // 作品ファイル側の題名も変更して保存する
    let opened_ep1 = app
        .open_project_from_path(&path_a_ep1_main.to_string_lossy(), "gui")
        .expect("open old ep1 main");
    app.rename_project(&opened_ep1.document.id, "決定版・後編本編", "gui")
        .expect("rename doc");
    app.save_project_to_path(&opened_ep1.document.id, &path_a_ep1_main.to_string_lossy())
        .expect("resave renamed doc");

    // アプリ再起動相当（新インスタンスで再読込）
    let restarted = new_isolated_app(&root);
    let hub_after = restarted.get_project_hub().expect("hub after restart");

    // 旧ep2（中身_旧EP2_本編）は新「第1話・改名後・冒頭エピソード」になっており、中身は一切入れ替わっていない
    let reopened_old_ep2 = restarted
        .open_project_from_path(&path_a_ep2_main.to_string_lossy(), "gui")
        .expect("reopen old ep2");
    assert_eq!(reopened_old_ep2.document.layers[0].name, "中身_旧EP2_本編");
    let ctx_old_ep2 = reopened_old_ep2
        .document
        .production_context
        .as_ref()
        .expect("old ep2 ctx");
    assert_eq!(ctx_old_ep2.production_uid, uid_old_ep2_main);
    assert_eq!(ctx_old_ep2.episode_id.as_deref(), Some(ep2.id.as_str()));
    assert_eq!(ctx_old_ep2.episode_order, Some(1));
    assert_eq!(ctx_old_ep2.episode_number, Some(1));
    assert_eq!(
        ctx_old_ep2.episode_title.as_deref(),
        Some("改名後・冒頭エピソード")
    );
    assert_eq!(
        ctx_old_ep2.series_title.as_deref(),
        Some("シリーズA・改訂版")
    );
    assert_eq!(
        ctx_old_ep2.deliverable_kind,
        ProductionDeliverableKind::Main
    );

    let tl_old_ep2 = restarted
        .get_timeline(&reopened_old_ep2.document.id)
        .expect("tl old ep2");
    let ep2_cues: Vec<&str> = tl_old_ep2
        .tracks
        .iter()
        .flat_map(|t| t.subtitle_cues.iter().map(|c| c.text.as_str()))
        .collect();
    assert_eq!(ep2_cues, vec!["セリフ_旧EP2_本編"]);

    // 旧ep1（中身_旧EP1_本編 & 予告）はどちらも新「第2話・改名後・後編エピソード」に追従し、本編/予告の区別も保持
    let reopened_old_ep1_main = restarted
        .open_project_from_path(&path_a_ep1_main.to_string_lossy(), "gui")
        .expect("reopen old ep1 main");
    assert_eq!(reopened_old_ep1_main.document.name, "決定版・後編本編");
    assert_eq!(
        reopened_old_ep1_main.document.layers[0].name,
        "中身_旧EP1_本編"
    );
    let ctx_old_ep1_main = reopened_old_ep1_main
        .document
        .production_context
        .as_ref()
        .expect("old ep1 main ctx");
    assert_eq!(ctx_old_ep1_main.production_uid, uid_old_ep1_main);
    assert_eq!(
        ctx_old_ep1_main.episode_id.as_deref(),
        Some(ep1.id.as_str())
    );
    assert_eq!(ctx_old_ep1_main.episode_order, Some(2));
    assert_eq!(ctx_old_ep1_main.episode_number, Some(2));
    assert_eq!(
        ctx_old_ep1_main.episode_title.as_deref(),
        Some("改名後・後編エピソード")
    );
    assert_eq!(
        ctx_old_ep1_main.deliverable_kind,
        ProductionDeliverableKind::Main
    );

    let reopened_old_ep1_trailer = restarted
        .open_project_from_path(&path_a_ep1_trailer.to_string_lossy(), "gui")
        .expect("reopen old ep1 trailer");
    assert_eq!(
        reopened_old_ep1_trailer.document.layers[0].name,
        "中身_旧EP1_予告"
    );
    let ctx_old_ep1_trailer = reopened_old_ep1_trailer
        .document
        .production_context
        .as_ref()
        .expect("old ep1 trailer ctx");
    assert_eq!(
        ctx_old_ep1_trailer.deliverable_kind,
        ProductionDeliverableKind::Trailer
    );
    assert_eq!(ctx_old_ep1_trailer.episode_order, Some(2));

    // 厳格な分離検証: シリーズA 同士は共有範囲を共有するが、シリーズB と単発広告には一切混ざらない
    let reopened_b = restarted
        .open_project_from_path(&path_b_ep1.to_string_lossy(), "gui")
        .expect("reopen series B");
    let reopened_standalone = restarted
        .open_project_from_path(&path_standalone.to_string_lossy(), "gui")
        .expect("reopen standalone");

    assert!(can_share_settings_between(
        Some(ctx_old_ep1_main),
        Some(ctx_old_ep2)
    ));
    assert!(can_share_settings_between(
        Some(ctx_old_ep1_main),
        Some(ctx_old_ep1_trailer)
    ));
    assert!(
        !can_share_settings_between(
            Some(ctx_old_ep1_main),
            reopened_b.document.production_context.as_ref()
        ),
        "Series A shared scope must NEVER leak into Series B"
    );
    assert!(
        !can_share_settings_between(
            Some(ctx_old_ep1_main),
            reopened_standalone.document.production_context.as_ref()
        ),
        "Series A shared scope must NEVER leak into standalone client ads"
    );
    assert!(reopened_standalone.document.production_context.is_none());
    assert_eq!(
        reopened_b
            .document
            .production_context
            .as_ref()
            .unwrap()
            .series_title
            .as_deref(),
        Some("シリーズB・別案件")
    );

    // Hub 上のシリーズB・単発も無傷
    let hub_standalone = hub_after
        .projects
        .iter()
        .find(|p| p.file_name == "spot_ad.sht")
        .expect("hub standalone");
    assert!(hub_standalone.production_context.is_none());
}

#[test]
fn scenario_3_legacy_sht_and_new_standalone_video_edit_save_deliver_without_series_registration() {
    let root = ScratchDir::new("legacy_and_standalone_compat");
    let app = new_isolated_app(&root);

    // 1. production_context フィールドを一切持たない旧形式 .sht ファイルを用意
    let legacy_path = root.path("default_projects/legacy_project_v0.sht");
    fs::create_dir_all(legacy_path.parent().unwrap()).expect("create default_projects");
    let legacy_json = r##"{
  "format": "shitateya-project",
  "format_version": 2,
  "id": "proj_legacy_001",
  "name": "過去の単発バナー案件",
  "revision": 3,
  "created_at": "2026-01-10T10:00:00Z",
  "updated_at": "2026-01-10T10:30:00Z",
  "canvas": {
    "width": 640,
    "height": 360,
    "fps": 30,
    "background_hex": "#18191c"
  },
  "crop": null,
  "master_adjustment": {
    "exposure": 0.0,
    "contrast": 0.0,
    "highlights": 0.0,
    "shadows": 0.0,
    "saturation": 0.0,
    "temperature": 0.0,
    "tint": 0.0,
    "sharpness": 0.0,
    "vignette": 0.0
  },
  "layers": [],
  "media_pool": [],
  "active_workspace": "photo",
  "timeline": null
}"##;
    fs::write(&legacy_path, legacy_json).expect("write legacy sht");

    // シリーズ登録 0 件のまま開く・編集・上書き保存・納品（PNG 書き出し）できる
    let hub_initial = app.get_project_hub().expect("hub with legacy sht");
    assert!(hub_initial.series.is_empty());
    assert_eq!(hub_initial.projects.len(), 1);
    assert!(hub_initial.projects[0].production_context.is_none());

    let opened_legacy = app
        .open_project_from_path(&legacy_path.to_string_lossy(), "gui")
        .expect("open legacy sht without series");
    assert!(opened_legacy.document.production_context.is_none());

    app.add_solid_fill_layer(
        &opened_legacy.document.id,
        "追加背景".to_string(),
        "#0f172a".to_string(),
        "gui",
    )
    .expect("edit legacy project");
    app.save_project_to_path(&opened_legacy.document.id, &legacy_path.to_string_lossy())
        .expect("save edited legacy project");

    let saved_legacy_raw = fs::read_to_string(&legacy_path).expect("read resaved legacy");
    assert!(
        !saved_legacy_raw.contains("production_context"),
        "standalone legacy save must omit production_context cleanly"
    );

    let legacy_deliver_png = root.path("deliver/legacy_out.png");
    let legacy_export = app
        .export_project_image(
            &opened_legacy.document.id,
            &legacy_deliver_png.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("deliver legacy project image");
    assert!(Path::new(&legacy_export.output_path).is_file());

    // 2. 新規の単発動画もシリーズ未登録のまま作成・編集・保存・納品できる
    let new_standalone = app
        .create_project(
            "新規単発クライアント動画".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#101820".to_string(),
            },
            "gui",
        )
        .expect("create new standalone");
    assert!(new_standalone.document.production_context.is_none());

    app.add_solid_fill_layer(
        &new_standalone.document.id,
        "ブランドカラー背景".to_string(),
        "#1e3a8a".to_string(),
        "gui",
    )
    .expect("edit standalone");

    let save_path = app
        .resolve_new_project_save_path(None, &new_standalone.document.name)
        .expect("resolve standalone default save path");
    app.save_project_to_path(&new_standalone.document.id, &save_path)
        .expect("save standalone without series");

    let standalone_deliver_png = root.path("deliver/standalone_out.png");
    let standalone_export = app
        .export_project_image(
            &new_standalone.document.id,
            &standalone_deliver_png.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("deliver standalone image");
    assert!(Path::new(&standalone_export.output_path).is_file());

    let hub_final = app.get_project_hub().expect("hub final");
    assert!(hub_final.series.is_empty());
    assert_eq!(hub_final.projects.len(), 2);
    assert!(hub_final
        .projects
        .iter()
        .all(|p| is_standalone_production(p.production_context.as_ref())));
}
