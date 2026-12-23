//! 素材の参照先（どこにある素材を、どのレイヤー・素材・クリップが使っているか）と、
//! プロジェクトを持ち運べる形にするための場所の計算。I/O は持たない。

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

/// 素材を使っている側の種類。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetUserKind {
    Layer,
    MediaAsset,
    TimelineClip,
    AudioSplitEdit,
}

/// 素材を使っている 1 か所（レイヤー・素材プールの素材・クリップ・別音声）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetUser {
    pub kind: AssetUserKind,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
    /// 複合クリップ（まとめた場面）内の素材の場合に所属場面の ID を保持する。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compound_id: Option<String>,
    /// 複合クリップ（まとめた場面）内の素材の場合に所属場面の名前を保持する。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compound_name: Option<String>,
}

/// 1 つの素材ファイルと、それを使っているすべての箇所。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetReference {
    pub path: String,
    pub used_by: Vec<AssetUser>,
}

/// 素材の場所の付け替え表（元の場所 → 新しい場所）。
pub type AssetRemap = BTreeMap<String, String>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetMove {
    pub from: String,
    pub to: String,
}

/// 収集先フォルダへ同梱する作品設定の要約ファイル名。
pub const PORTABLE_SETTINGS_MANIFEST_FILENAME: &str = "settings_manifest.json";

/// 複数案の納品一式で共有素材を集約するサブフォルダ名。
pub const SHARED_ASSETS_DIR_NAME: &str = "shared_assets";

/// 複数案の納品一式で各案の設定マニフェストを分離保存するサブフォルダ名。
pub const BUNDLE_MANIFESTS_DIR_NAME: &str = "manifests";

/// 無劣化の重複排除による容量削減であることを示す区分。
pub const LOSSLESS_DEDUP_SAVINGS_KIND: &str = "lossless_deduplication";

/// 複数案一式バンドルの作成要求。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MultiProjectBundleRequest {
    pub project_files: Vec<String>,
    pub output_dir: String,
    #[serde(default)]
    pub excluded_non_redistributable_paths: Vec<String>,
}

/// 一式バンドル内に書き出された各作品の記録。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundledProjectEntry {
    pub original_path: String,
    pub bundled_project_path: String,
    pub project_name: String,
    pub asset_count: u32,
    pub missing_count: u32,
    pub excluded_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_manifest_path: Option<String>,
}

/// 再配布不可により同梱・取り出しから除外した原本の記録。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExcludedAssetEntry {
    pub path: String,
    pub reason: String,
    pub used_by_projects: Vec<String>,
}

/// 複数案バンドル作成時に見つからなかった素材の記録。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundleMissingAsset {
    pub project_path: String,
    pub path: String,
    pub used_by: Vec<AssetUser>,
}

/// 複数案一式バンドルの作成結果と無劣化重複排除レポート。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MultiProjectBundleReport {
    pub output_dir: String,
    pub bundled_projects: Vec<BundledProjectEntry>,
    pub shared_assets_dir: String,
    pub unique_shared_assets: u32,
    pub total_asset_references: u32,
    pub deduplicated_reference_count: u32,
    pub naive_individual_bytes: u64,
    pub deduplicated_shared_bytes: u64,
    pub dedup_saved_bytes: u64,
    pub dedup_saved_percent: f64,
    pub savings_kind: String,
    pub excluded_non_redistributable: Vec<ExcludedAssetEntry>,
    pub missing: Vec<BundleMissingAsset>,
    pub copied_assets: Vec<AssetMove>,
    pub reused_assets: Vec<AssetMove>,
}

/// 共有素材一式から 1 案だけを単独取り出しした結果レポート。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtractedBundleProjectReport {
    pub source_project_path: String,
    pub output_dir: String,
    pub extracted_project_path: String,
    pub assets_dir: String,
    pub project_name: String,
    pub copied_assets: Vec<AssetMove>,
    pub reused_assets: Vec<AssetMove>,
    pub extracted_bytes: u64,
    pub excluded_non_redistributable: Vec<ExcludedAssetEntry>,
    pub missing: Vec<AssetReference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_manifest_path: Option<String>,
}

/// クリップ（本編・複合クリップ内）が参照する設定・見本・採用版・例外の記録。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortableSettingUsage {
    pub clip_id: String,
    pub clip_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compound_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compound_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub character_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub costume_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setting_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub costume_override: Option<String>,
}

/// 作品から参照された設定・採用版・カット固有例外のみを保持する可搬マニフェスト。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortableSettingsManifest {
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub production_uid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_scope_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub adopted_versions: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub referenced_character_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub referenced_location_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub referenced_costume_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cut_overrides: Vec<PortableSettingUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub usages: Vec<PortableSettingUsage>,
}

/// 素材をまとめた結果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetCollectionReport {
    pub assets_dir: String,
    pub copied: Vec<AssetMove>,
    /// すでにまとめ先にある同じ中身のファイルを使い直した素材。
    pub reused: Vec<AssetMove>,
    /// すでにプロジェクトのフォルダの中にあり、そのまま持ち運べる素材の数。
    pub already_inside_count: u32,
    pub missing: Vec<AssetReference>,
    /// 同梱した設定マニフェストの保存先（設定参照がある場合のみ）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_manifest_path: Option<String>,
    /// 元の場所へ接続せずに確認できる設定・採用版・例外の要約。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_manifest: Option<PortableSettingsManifest>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AmbiguousRelink {
    pub path: String,
    pub candidates: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelinkNeedsConfirmation {
    pub path: String,
    pub candidate: String,
    pub expected_size_bytes: u64,
    pub candidate_size_bytes: u64,
}

/// つなぎ直しの結果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetRelinkReport {
    pub relinked: Vec<AssetMove>,
    pub ambiguous: Vec<AmbiguousRelink>,
    pub needs_confirmation: Vec<RelinkNeedsConfirmation>,
    pub still_missing: Vec<AssetReference>,
}

/// 同じ素材を使う箇所を 1 つの参照にまとめる（最初に現れた順を保つ）。
pub fn group_asset_references(
    entries: impl IntoIterator<Item = (String, AssetUser)>,
) -> Vec<AssetReference> {
    let mut grouped: Vec<AssetReference> = Vec::new();
    for (path, user) in entries {
        if path.trim().is_empty() {
            continue;
        }
        match grouped.iter_mut().find(|reference| reference.path == path) {
            Some(reference) => reference.used_by.push(user),
            None => grouped.push(AssetReference {
                path,
                used_by: vec![user],
            }),
        }
    }
    grouped
}

/// `..` や `.` を文字の上だけで畳む（ファイルシステムは見ない）。
/// 先頭の `..` 同士は打ち消さずに残し、`../../x` のような親脱出を潰さない。
pub fn normalize_lexically(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                let can_pop_normal =
                    matches!(out.components().next_back(), Some(Component::Normal(_)));
                if can_pop_normal {
                    out.pop();
                } else {
                    out.push(component.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// 保存用の記録: プロジェクトのフォルダの中なら `/` 区切りの相対的な場所、外なら元の場所。
pub fn portable_reference(absolute_path: &str, project_dir: &str) -> String {
    let path = normalize_lexically(Path::new(absolute_path));
    let dir = normalize_lexically(Path::new(project_dir));
    match path.strip_prefix(&dir) {
        Ok(relative) if !relative.as_os_str().is_empty() => relative
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
        _ => absolute_path.to_string(),
    }
}

/// 記録された場所が相対的な場所か（`/` でも `\` でも区切れる）。
pub fn is_relative_reference(stored: &str) -> bool {
    let trimmed = stored.trim();
    !trimmed.is_empty()
        && !Path::new(trimmed).is_absolute()
        && !trimmed.starts_with('/')
        && !trimmed.starts_with('\\')
        && !has_windows_drive_prefix(trimmed)
}

/// 相対的な記録を、基準のフォルダからの完全な場所へ戻す。
pub fn resolve_reference(stored: &str, base_dir: &str) -> String {
    if !is_relative_reference(stored) {
        return stored.to_string();
    }
    let mut joined = PathBuf::from(base_dir);
    for segment in stored.split(['/', '\\']).filter(|s| !s.is_empty()) {
        joined.push(segment);
    }
    normalize_lexically(&joined).to_string_lossy().into_owned()
}

/// まとめ先のフォルダ名（`<プロジェクト名>_assets`）。
pub fn assets_folder_name(project_file_stem: &str) -> String {
    let stem = project_file_stem.trim();
    let stem = if stem.is_empty() { "project" } else { stem };
    format!("{stem}_assets")
}

/// 同じ名前のファイルがあるときに試す名前の順（`photo.png`, `photo_2.png`, `photo_3.png`, …）。
pub fn candidate_file_names(file_name: &str) -> impl Iterator<Item = String> + '_ {
    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "asset".to_string());
    let extension = path
        .extension()
        .map(|ext| format!(".{}", ext.to_string_lossy()));
    (1u32..).map(move |n| {
        let ext = extension.as_deref().unwrap_or("");
        if n == 1 {
            format!("{stem}{ext}")
        } else {
            format!("{stem}_{n}{ext}")
        }
    })
}

/// 付随ファイルを持つ 3D モデル（`.gltf` / `.obj`）を衝突時に隔離するサブフォルダ候補名
/// （`scene`, `scene_2`, `scene_3`, …）。
pub fn candidate_model_subdir_names(file_name: &str) -> impl Iterator<Item = String> {
    let raw_stem = Path::new(file_name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = if raw_stem.trim().is_empty() || raw_stem == "." || raw_stem == ".." {
        "model".to_string()
    } else {
        raw_stem
    };
    (1u32..).map(move |n| {
        if n == 1 {
            stem.clone()
        } else {
            format!("{stem}_{n}")
        }
    })
}

/// バンドル内の `.sht` ファイル候補名（`variant.sht`, `variant_2.sht`, …）。
pub fn candidate_project_file_names(file_name: &str) -> impl Iterator<Item = String> {
    let raw_stem = Path::new(file_name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = if raw_stem.trim().is_empty() || raw_stem == "." || raw_stem == ".." {
        "project".to_string()
    } else {
        raw_stem
    };
    (1u32..).map(move |n| {
        if n == 1 {
            format!("{stem}.sht")
        } else {
            format!("{stem}_{n}.sht")
        }
    })
}

/// 複数案バンドル内の各案専用設定マニフェスト名（`<bundled_stem>.settings_manifest.json`）。
pub fn bundle_settings_manifest_filename(bundled_stem: &str) -> String {
    let stem = bundled_stem.trim();
    let stem = if stem.is_empty() { "project" } else { stem };
    format!("{stem}.{PORTABLE_SETTINGS_MANIFEST_FILENAME}")
}

/// 無劣化の重複排除で省けたバイト数と割合を算出する（0 除算・NaN を防ぐ）。
pub fn compute_dedup_savings(
    naive_individual_bytes: u64,
    deduplicated_shared_bytes: u64,
) -> (u64, f64) {
    let saved = naive_individual_bytes.saturating_sub(deduplicated_shared_bytes);
    if naive_individual_bytes == 0 {
        (0, 0.0)
    } else {
        (
            saved,
            (saved as f64 / naive_individual_bytes as f64) * 100.0,
        )
    }
}

/// 文字上（`normalize_lexically`）で `candidate` が `root` と同一またはその配下にあるか判定する。
pub fn is_path_inside_or_equal(candidate: &Path, root: &Path) -> bool {
    let norm_candidate = normalize_lexically(candidate);
    let norm_root = normalize_lexically(root);
    norm_candidate == norm_root || norm_candidate.starts_with(&norm_root)
}

/// 相対パスが親ディレクトリへ脱出しない安全な可搬参照か判定する。
pub fn is_safe_portable_relative_path(stored: &str) -> bool {
    is_relative_reference(stored) && safe_relative_companion_subpath(stored).is_some()
}

/// 見つからない素材 1 つに対する、同じ名前の候補からの判定。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelinkMatch {
    Unique(String),
    Ambiguous(Vec<String>),
    SizeMismatch {
        candidate: String,
        expected: u64,
        actual: u64,
    },
    NotFound,
}

/// 同じ名前のファイル（候補とその大きさ）から、つなぎ直し先を 1 つに決められるかを判定する。
/// 大きさの記録（`expected_size`）があり、唯一の候補の大きさが違うときは取り違えとみなす。
pub fn match_relink_candidate(
    missing_path: &str,
    candidates: &[(String, u64)],
    expected_size: Option<u64>,
) -> RelinkMatch {
    let Some(wanted) = file_name_of(missing_path) else {
        return RelinkMatch::NotFound;
    };
    let same_name: Vec<&(String, u64)> = candidates
        .iter()
        .filter(|(path, _)| file_name_of(path).as_deref() == Some(wanted.as_str()))
        .collect();
    match same_name.as_slice() {
        [] => RelinkMatch::NotFound,
        [(path, size)] => match expected_size {
            Some(expected) if expected > 0 && expected != *size => RelinkMatch::SizeMismatch {
                candidate: path.clone(),
                expected,
                actual: *size,
            },
            _ => RelinkMatch::Unique(path.clone()),
        },
        many => RelinkMatch::Ambiguous(many.iter().map(|(path, _)| path.clone()).collect()),
    }
}

fn file_name_of(path: &str) -> Option<String> {
    path.rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .map(str::to_string)
}

fn has_windows_drive_prefix(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

impl super::ProjectDocument {
    /// Photo 側（レイヤー・素材プール）が使う素材の一覧（重複を含む、現れた順）。
    pub fn asset_reference_entries(&self) -> Vec<(String, AssetUser)> {
        let layers = self.layers.iter().filter_map(|layer| {
            layer.source_path.as_ref().map(|path| {
                (
                    path.clone(),
                    AssetUser {
                        kind: AssetUserKind::Layer,
                        id: layer.id.clone(),
                        name: layer.name.clone(),
                        track_id: None,
                        compound_id: None,
                        compound_name: None,
                    },
                )
            })
        });
        let media = self.media_pool.iter().map(|asset| {
            (
                asset.path.clone(),
                AssetUser {
                    kind: AssetUserKind::MediaAsset,
                    id: asset.id.clone(),
                    name: asset.name.clone(),
                    track_id: None,
                    compound_id: None,
                    compound_name: None,
                },
            )
        });
        layers.chain(media).collect()
    }

    /// 付け替え表に載っている素材の場所を書き換え、書き換えた箇所の数を返す。
    pub fn remap_asset_paths(&mut self, remap: &AssetRemap) -> usize {
        let mut changed = 0;
        for layer in &mut self.layers {
            if let Some(next) = layer.source_path.as_ref().and_then(|p| remap.get(p)) {
                layer.source_path = Some(next.clone());
                changed += 1;
            }
        }
        for asset in &mut self.media_pool {
            if let Some(next) = remap.get(&asset.path) {
                asset.path = next.clone();
                changed += 1;
            }
        }
        changed
    }
}

/// つなぎ直しの指示: 同じ名前で探すフォルダと、明示した付け替え。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetRelinkRequest {
    #[serde(default)]
    pub search_dir: Option<String>,
    #[serde(default)]
    pub replacements: Vec<AssetMove>,
}

/// `.gltf` JSON が参照している外部ファイル（`.bin` バッファ・外部テクスチャ画像）の安全な相対パスを抽出する。
pub fn extract_gltf_companion_uris(bytes: &[u8]) -> Vec<String> {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Vec::new();
    };
    let Ok(root) = serde_json::from_str::<serde_json::Value>(text.trim_end_matches('\0')) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for section in ["buffers", "images"] {
        let Some(items) = root.get(section).and_then(serde_json::Value::as_array) else {
            continue;
        };
        for item in items {
            let Some(uri) = item.get("uri").and_then(serde_json::Value::as_str) else {
                continue;
            };
            if let Some(rel) = safe_relative_companion_subpath(uri) {
                if !out.contains(&rel) {
                    out.push(rel);
                }
            }
        }
    }
    out
}

const OBJ_MTL_EXTENSIONS: &[&str] = &[".mtl"];
const MTL_TEXTURE_DIRECTIVES: &[&str] = &[
    "map_kd", "map_ka", "map_ks", "map_ns", "map_d", "map_bump", "bump", "norm", "disp", "decal",
    "refl", "map_pr", "map_pm", "map_ps", "map_ke",
];
const MTL_TEXTURE_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp", ".tif", ".tiff", ".exr", ".hdr", ".dds",
    ".ktx", ".ktx2",
];

fn ends_with_any_ext_ignore_case(value: &str, exts: &[&str]) -> bool {
    let trimmed = value.trim_end();
    exts.iter().any(|ext| {
        trimmed.len() >= ext.len()
            && trimmed.is_char_boundary(trimmed.len() - ext.len())
            && trimmed[trimmed.len() - ext.len()..].eq_ignore_ascii_case(ext)
    })
}

/// 値に含まれるファイル名の一部としての `#` を保持しつつ、
/// 既知の拡張子の後ろに空白付きで続く末尾 `#` コメントのみを除去する。
fn strip_wavefront_inline_comment<'a>(raw: &'a str, known_exts: &[&str]) -> &'a str {
    let trimmed = raw.trim();
    for (idx, ch) in trimmed.char_indices() {
        if ch != '#' {
            continue;
        }
        let before = &trimmed[..idx];
        if !before.chars().next_back().is_some_and(char::is_whitespace) {
            continue;
        }
        let prefix = before.trim_end();
        let after = trimmed[idx + 1..].trim_end();
        if ends_with_any_ext_ignore_case(prefix, known_exts)
            && !ends_with_any_ext_ignore_case(after, known_exts)
        {
            return prefix;
        }
    }
    trimmed
}

/// 生スライスの先頭から 1 トークン（空白区切り）を切り出し、`(token, remainder)` を返す。
fn split_first_token_preserve_rest(input: &str) -> Option<(&str, &str)> {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    let end = trimmed
        .char_indices()
        .find(|(_, ch)| ch.is_whitespace())
        .map_or(trimmed.len(), |(idx, _)| idx);
    Some((&trimmed[..end], &trimmed[end..]))
}

/// `.mtl` の `map_*` オプション引数を生スライス上で読み飛ばし、ファイル名先頭以降のスライスを返す。
/// 連続空白を含むファイル名を潰さないよう `split_whitespace().join(" ")` は使わない。
fn skip_mtl_map_options(raw_args: &str) -> &str {
    let mut cursor = raw_args.trim_start();
    while let Some((tok, rest)) = split_first_token_preserve_rest(cursor) {
        match tok {
            "-blendu" | "-blendv" | "-bm" | "-boost" | "-cc" | "-clamp" | "-imfchan"
            | "-texres" => {
                if let Some((_, after_val)) = split_first_token_preserve_rest(rest) {
                    cursor = after_val.trim_start();
                } else {
                    return "";
                }
            }
            "-mm" => {
                let mut next = rest;
                let mut skipped = 0;
                while skipped < 2 {
                    if let Some((_, after_val)) = split_first_token_preserve_rest(next) {
                        next = after_val;
                        skipped += 1;
                    } else {
                        return "";
                    }
                }
                cursor = next.trim_start();
            }
            "-o" | "-s" | "-t" => {
                let mut next = rest;
                let mut consumed = 0;
                while consumed < 3 {
                    let Some((num_tok, after_num)) = split_first_token_preserve_rest(next) else {
                        break;
                    };
                    if num_tok.parse::<f32>().is_ok_and(f32::is_finite) {
                        next = after_num;
                        consumed += 1;
                    } else {
                        break;
                    }
                }
                cursor = next.trim_start();
            }
            _ => break,
        }
    }
    cursor
}

/// `.obj` テキストが `mtllib` で参照している `.mtl` ファイルの安全な相対パスを抽出する。
pub fn extract_obj_mtllib_uris(bytes: &[u8]) -> Vec<String> {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("mtllib") {
            if rest.chars().next().is_some_and(char::is_whitespace) {
                let cleaned = strip_wavefront_inline_comment(rest, OBJ_MTL_EXTENSIONS);
                if !cleaned.is_empty() {
                    if let Some(rel) = safe_relative_companion_subpath(cleaned) {
                        if !out.contains(&rel) {
                            out.push(rel);
                        }
                    }
                }
            }
        }
    }
    out
}

/// `.mtl` テキストが `map_Kd` 等で参照しているテクスチャ画像の安全な相対パスを抽出する。
pub fn extract_mtl_texture_uris(bytes: &[u8]) -> Vec<String> {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((tag, rest)) = split_first_token_preserve_rest(line) else {
            continue;
        };
        if !MTL_TEXTURE_DIRECTIVES.contains(&tag.to_ascii_lowercase().as_str()) {
            continue;
        }
        let candidate_raw = skip_mtl_map_options(rest);
        let candidate = strip_wavefront_inline_comment(candidate_raw, MTL_TEXTURE_EXTENSIONS);
        if !candidate.is_empty() {
            if let Some(rel) = safe_relative_companion_subpath(candidate) {
                if !out.contains(&rel) {
                    out.push(rel);
                }
            }
        }
    }
    out
}

/// URI をパーセントデコードし、親フォルダ配下に収まる安全な相対パスへ正規化する。
pub fn safe_relative_companion_subpath(raw_uri: &str) -> Option<String> {
    let trimmed = raw_uri.trim();
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || (trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("data:"))
        || trimmed.contains("://")
        || !is_relative_reference(trimmed)
    {
        return None;
    }
    let decoded = percent_decode_uri_string(trimmed);
    if decoded.contains('\0') {
        return None;
    }
    let normalized = normalize_lexically(Path::new(&decoded.replace('\\', "/")));
    let mut segments = Vec::new();
    for comp in normalized.components() {
        match comp {
            Component::Normal(seg) => segments.push(seg.to_string_lossy().into_owned()),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if segments.is_empty() {
        None
    } else {
        Some(segments.join("/"))
    }
}

fn percent_decode_uri_string(input: &str) -> String {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            let hi = (raw[i + 1] as char).to_digit(16);
            let lo = (raw[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(raw[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}
