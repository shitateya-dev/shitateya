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
pub fn normalize_lexically(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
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
