//! 利用者シナリオ: 作品の既定の保存先・登録済み案件フォルダ・前回の作品・用途別フォルダ分離（Issue #421）
//!
//! 正本は `docs/system/scenarios/project-hub-default-folder.md`。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::hub::{DialogKind, ProjectSourceKind};
use shitateya_core::features::project::domain::CanvasSpec;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue421_core_{label}_{}_{seq}",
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

fn create_and_save_project(
    app: &ShitateyaApp,
    name: &str,
    width: u32,
    height: u32,
    fps: u32,
    save_path: &Path,
) -> String {
    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width,
                height,
                fps,
                background_hex: "#18191c".to_string(),
            },
            "test",
        )
        .expect("create project");
    app.add_solid_fill_layer(
        &created.document.id,
        "背景レイヤー".to_string(),
        "#1e293b".to_string(),
        "test",
    )
    .expect("add layer");
    let saved = app
        .save_project_to_path(&created.document.id, &save_path.to_string_lossy())
        .expect("save project");
    saved.file_path.expect("saved file_path")
}

#[test]
fn scenario_default_folder_persistence_and_one_off_save_isolation() {
    let root = ScratchDir::new("default_and_oneoff");
    let app = new_isolated_app(&root);

    // 1. 初回利用（設定ファイルなし）でも既定の保存先が確定し、自動作成される
    let initial = app.get_project_hub().expect("initial hub");
    assert!(!initial.default_projects_dir_is_custom);
    assert_eq!(
        PathBuf::from(&initial.default_projects_dir),
        root.path("default_projects")
    );
    assert!(root.path("default_projects").is_dir());

    // 新規作品の既定保存パスを解決して保存すると「プロジェクトを開く」に即座に出る
    let default_target = app
        .resolve_new_project_save_path(None, "初回のバナー案")
        .expect("resolve default save path");
    assert!(
        Path::new(&default_target).starts_with(root.path("default_projects")),
        "default target must sit inside default_projects_dir: {default_target}"
    );
    create_and_save_project(
        &app,
        "初回のバナー案",
        1080,
        1080,
        30,
        Path::new(&default_target),
    );

    let after_first = app.get_project_hub().expect("hub after first save");
    assert_eq!(after_first.projects.len(), 1);
    assert_eq!(after_first.projects[0].title, "初回のバナー案");
    assert_eq!(after_first.projects[0].width, 1080);
    assert_eq!(after_first.projects[0].height, 1080);
    assert_eq!(after_first.projects[0].layer_count, 1);
    assert_eq!(
        after_first.projects[0].source_kind,
        ProjectSourceKind::DefaultFolder
    );

    // 2. 既定の保存先を変更すると再起動後（新インスタンス）も維持される
    let custom_dir = root.path("custom_studio_projects");
    let updated = app
        .set_default_projects_dir(&custom_dir.to_string_lossy())
        .expect("set custom default dir");
    assert!(updated.default_projects_dir_is_custom);
    let canonical_custom = fs::canonicalize(&custom_dir).expect("canonical custom dir");
    assert_eq!(
        PathBuf::from(&updated.default_projects_dir),
        canonical_custom
    );

    // 今回だけ別の場所に保存（one-off save）しても既定の保存先は変わらない
    let one_off_dir = root.path("one_off_delivery");
    let one_off_file = one_off_dir.join("temporary_export.sht");
    let saved_one_off = create_and_save_project(
        &app,
        "一時納品用プロジェクト",
        1920,
        1080,
        30,
        &one_off_file,
    );
    app.record_recent_project(&saved_one_off, "一時納品用プロジェクト")
        .expect("record recent");
    app.set_dialog_dir(DialogKind::ProjectSave, &one_off_dir.to_string_lossy())
        .expect("set project_save dialog dir");

    // 再起動をシミュレート（新しい ShitateyaApp で同じ project_hub.json を読み込む）
    let restarted = new_isolated_app(&root);
    let hub_after_restart = restarted.get_project_hub().expect("hub after restart");
    assert!(hub_after_restart.default_projects_dir_is_custom);
    assert_eq!(
        PathBuf::from(&hub_after_restart.default_projects_dir),
        canonical_custom,
        "one-off save must NEVER mutate default_projects_dir"
    );
    // 前回の作品として即座に再開候補に挙がる
    assert_eq!(
        hub_after_restart
            .last_opened_project_path
            .as_deref()
            .map(PathBuf::from),
        Some(fs::canonicalize(&one_off_file).expect("canonical one-off"))
    );
    assert!(
        hub_after_restart
            .projects
            .iter()
            .any(|p| p.title == "一時納品用プロジェクト" && p.is_last_opened),
        "last opened one-off project must be highlighted as is_last_opened"
    );
}

#[test]
fn scenario_registered_team_folder_inplace_edit_recursive_discovery_and_same_name_disambiguation() {
    let root = ScratchDir::new("registered_and_disambig");
    let app = new_isolated_app(&root);

    // チームで Git 管理している 2 つの案件フォルダを用意
    let client_a_root = root.path("repos/client-a-campaign");
    let client_b_root = root.path("repos/client-b-campaign");
    fs::create_dir_all(client_a_root.join(".git")).expect("create .git");
    fs::create_dir_all(client_a_root.join("node_modules/pkg")).expect("create node_modules");
    fs::create_dir_all(client_a_root.join("spring/banners")).expect("create client-a nested");
    fs::create_dir_all(client_b_root.join("spring/banners")).expect("create client-b nested");

    // .git や node_modules 内のダミー .sht は探索対象から除外されるべき
    create_and_save_project(
        &app,
        "Ignored Git Internal",
        640,
        360,
        30,
        &client_a_root.join(".git/ignored.sht"),
    );
    create_and_save_project(
        &app,
        "Ignored Node Modules",
        640,
        360,
        30,
        &client_a_root.join("node_modules/pkg/ignored.sht"),
    );

    // 同じファイル名 `banner.sht` を異なる案件フォルダの同じサブ階層に配置
    let banner_a = client_a_root.join("spring/banners/banner.sht");
    let banner_b = client_b_root.join("spring/banners/banner.sht");
    create_and_save_project(&app, "春セール広告", 1080, 1920, 30, &banner_a);
    create_and_save_project(&app, "春セール広告", 1080, 1080, 30, &banner_b);

    // 両方の案件フォルダを登録
    app.add_registered_project_folder(&client_a_root.to_string_lossy(), Some("Client A 案件"))
        .expect("register client A");
    app.add_registered_project_folder(&client_b_root.to_string_lossy(), Some("Client B 案件"))
        .expect("register client B");

    // 再起動後も登録済みフォルダと再帰探索結果が維持される
    let restarted = new_isolated_app(&root);
    let hub = restarted.get_project_hub().expect("hub after restart");
    assert_eq!(hub.registered_folders.len(), 2);

    // .git / node_modules は除外され、2 件の `banner.sht` だけが見つかる
    assert_eq!(
        hub.projects.len(),
        2,
        "expected exactly 2 discovered banner.sht files, got: {:?}",
        hub.projects.iter().map(|p| &p.path).collect::<Vec<_>>()
    );
    assert!(hub
        .projects
        .iter()
        .all(|p| !p.path.contains(".git") && !p.path.contains("node_modules")));

    let entry_a = hub
        .projects
        .iter()
        .find(|p| p.source_folder_label == "Client A 案件")
        .expect("Client A banner discovered");
    let entry_b = hub
        .projects
        .iter()
        .find(|p| p.source_folder_label == "Client B 案件")
        .expect("Client B banner discovered");
    assert_eq!(entry_a.file_name, "banner.sht");
    assert_eq!(entry_b.file_name, "banner.sht");
    assert_ne!(entry_a.canonical_path, entry_b.canonical_path);
    assert_eq!(
        entry_a.parent_display_path,
        "Client A 案件 / spring/banners"
    );
    assert_eq!(
        entry_b.parent_display_path,
        "Client B 案件 / spring/banners"
    );

    // Client A の作品を元の場所から開いて編集し、そのまま上書き保存する
    let opened = restarted
        .open_project_from_path(&entry_a.path, "gui")
        .expect("open Client A banner");
    restarted
        .add_solid_fill_layer(
            &opened.document.id,
            "追加キャッチコピー".to_string(),
            "#0f172a".to_string(),
            "gui",
        )
        .expect("add layer to Client A");
    let saved = restarted
        .save_project_to_path(&opened.document.id, &entry_a.path)
        .expect("save Client A in-place");
    assert_eq!(
        fs::canonicalize(saved.file_path.as_deref().unwrap()).expect("canonical saved"),
        fs::canonicalize(&banner_a).expect("canonical banner A")
    );

    // 既定の保存先には一切コピーが作られていないこと！
    let default_entries: Vec<_> = fs::read_dir(root.path("default_projects"))
        .expect("read default_projects")
        .filter_map(Result::ok)
        .collect();
    assert!(
        default_entries.is_empty(),
        "editing a registered folder project must NOT copy anything into default_projects_dir: {default_entries:?}"
    );

    // Client A はレイヤー 2 に更新され、Client B はレイヤー 1 のまま無傷であること
    let hub_after_edit = restarted
        .get_project_hub()
        .expect("hub after in-place save");
    let updated_a = hub_after_edit
        .projects
        .iter()
        .find(|p| p.source_folder_label == "Client A 案件")
        .expect("Client A after save");
    let untouched_b = hub_after_edit
        .projects
        .iter()
        .find(|p| p.source_folder_label == "Client B 案件")
        .expect("Client B untouched");
    assert_eq!(updated_a.layer_count, 2);
    assert_eq!(untouched_b.layer_count, 1);

    // 登録フォルダを削除しても元のファイル自体は消えず、一覧からだけ外れる
    let folder_b_id = hub_after_edit
        .registered_folders
        .iter()
        .find(|f| f.label == "Client B 案件")
        .expect("folder B")
        .id
        .clone();
    let hub_after_remove = restarted
        .remove_registered_project_folder(&folder_b_id)
        .expect("remove folder B");
    assert_eq!(hub_after_remove.registered_folders.len(), 1);
    assert!(
        banner_b.is_file(),
        "removing registered folder must never delete files on disk"
    );
}

#[test]
fn scenario_separated_dialog_dirs_never_interfere_with_project_folders() {
    let root = ScratchDir::new("dialog_dirs_isolation");
    let app = new_isolated_app(&root);

    let initial_default = app.default_projects_dir().expect("default dir");

    // 作品を開くダイアログの記憶を設定
    app.set_dialog_dir(DialogKind::ProjectOpen, "/work/projects-browse")
        .expect("set project_open");

    // 素材読み込み（写真）と完成画像書き出しで別フォルダを使う
    app.set_dialog_dir(DialogKind::MediaImport, "/photos/2026-shoot")
        .expect("set media_import");
    app.set_dialog_dir(DialogKind::ExportOutput, "/exports/final-banners")
        .expect("set export_output");
    app.set_dialog_dir(DialogKind::ProjectSave, "/tmp/one-off-saves")
        .expect("set project_save");

    // 再起動後も 4 種が厳密に分離されており、既定の保存先も変わらない
    let restarted = new_isolated_app(&root);
    assert_eq!(
        restarted
            .get_dialog_dir(DialogKind::ProjectOpen)
            .expect("get project_open"),
        Some("/work/projects-browse".to_string())
    );
    assert_eq!(
        restarted
            .get_dialog_dir(DialogKind::ProjectSave)
            .expect("get project_save"),
        Some("/tmp/one-off-saves".to_string())
    );
    assert_eq!(
        restarted
            .get_dialog_dir(DialogKind::MediaImport)
            .expect("get media_import"),
        Some("/photos/2026-shoot".to_string())
    );
    assert_eq!(
        restarted
            .get_dialog_dir(DialogKind::ExportOutput)
            .expect("get export_output"),
        Some("/exports/final-banners".to_string())
    );
    assert_eq!(
        restarted
            .default_projects_dir()
            .expect("default dir unchanged"),
        initial_default
    );
}
