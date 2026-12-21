//! Unified font discovery, family/weight matching, alias resolution, and deterministic fallback
//! catalog shared by Photo text layers (`render`) and Timeline subtitles (`timeline`).
//!
//! Keeping discovery, alias tables, weight parsing, and fallback ordering in one place guarantees
//! that requesting the same font family (or an unavailable one) resolves to the exact same
//! concrete font file, face index, family name, and glyph fallback chain in both Photo exports
//! and Timeline preview/video exports.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use ab_glyph::{Font, FontVec};
use fontdb::{Database, FaceInfo, Family, Language, Query, Source, Stretch, Style, Weight, ID};
use thiserror::Error;

/// Path-list environment variable (`:` on Unix, `;` on Windows) that replaces system font
/// discovery when set.
pub const FONT_DIRS_ENV: &str = "SHITATEYA_FONT_DIRS";

/// Default typographic weight used when no weight suffix is specified in a family string.
pub const DEFAULT_FONT_WEIGHT: u16 = 400;

/// Japanese-capable gothic (sans-serif) families, most preferred first.
pub const SANS_FAMILIES: &[&str] = &[
    "Noto Sans CJK JP",
    "Noto Sans JP",
    "Source Han Sans JP",
    "IPAexGothic",
    "IPAGothic",
    "TakaoGothic",
    "VL Gothic",
    "Hiragino Sans",
    "Hiragino Kaku Gothic ProN",
    "Yu Gothic",
    "YuGothic",
    "Meiryo",
    "DejaVu Sans",
    "Liberation Sans",
    "Noto Sans",
    "Helvetica Neue",
    "Helvetica",
    "Arial",
];

/// Japanese-capable mincho (serif) families, most preferred first.
pub const SERIF_FAMILIES: &[&str] = &[
    "Noto Serif CJK JP",
    "Noto Serif JP",
    "Source Han Serif JP",
    "IPAexMincho",
    "IPAMincho",
    "TakaoMincho",
    "Hiragino Mincho ProN",
    "Yu Mincho",
    "YuMincho",
    "DejaVu Serif",
    "Liberation Serif",
    "Noto Serif",
    "Times New Roman",
    "Times",
];

/// Monospace families, most preferred first.
pub const MONO_FAMILIES: &[&str] = &[
    "Noto Sans Mono CJK JP",
    "DejaVu Sans Mono",
    "Liberation Mono",
    "Noto Sans Mono",
    "Menlo",
    "SF Mono",
    "Courier New",
    "Courier",
    "Monaco",
];

/// Cross-platform equivalent family names for the same typeface.
///
/// Matching an alias counts as fulfilling the requested family (`fell_back == false`) rather than
/// substituting an unrelated fallback typeface.
const FAMILY_ALIASES: &[(&str, &[&str])] = &[
    (
        "noto sans jp",
        &["Noto Sans JP", "Noto Sans CJK JP", "Source Han Sans JP"],
    ),
    (
        "noto sans cjk jp",
        &["Noto Sans CJK JP", "Noto Sans JP", "Source Han Sans JP"],
    ),
    (
        "source han sans jp",
        &["Source Han Sans JP", "Noto Sans CJK JP", "Noto Sans JP"],
    ),
    (
        "noto serif jp",
        &["Noto Serif JP", "Noto Serif CJK JP", "Source Han Serif JP"],
    ),
    (
        "noto serif cjk jp",
        &["Noto Serif CJK JP", "Noto Serif JP", "Source Han Serif JP"],
    ),
    (
        "source han serif jp",
        &["Source Han Serif JP", "Noto Serif CJK JP", "Noto Serif JP"],
    ),
    ("yu gothic", &["Yu Gothic", "YuGothic", "Yu Gothic UI"]),
    ("yugothic", &["YuGothic", "Yu Gothic", "Yu Gothic UI"]),
    ("游ゴシック", &["Yu Gothic", "YuGothic", "Yu Gothic UI"]),
    ("yu mincho", &["Yu Mincho", "YuMincho"]),
    ("yumincho", &["YuMincho", "Yu Mincho"]),
    ("游明朝", &["Yu Mincho", "YuMincho"]),
    (
        "hiragino sans",
        &["Hiragino Sans", "Hiragino Kaku Gothic ProN"],
    ),
    (
        "hiragino kaku gothic pron",
        &["Hiragino Kaku Gothic ProN", "Hiragino Sans"],
    ),
    (
        "ヒラギノ角ゴ",
        &["Hiragino Sans", "Hiragino Kaku Gothic ProN"],
    ),
    (
        "ヒラギノ角ゴシック",
        &["Hiragino Sans", "Hiragino Kaku Gothic ProN"],
    ),
    ("hiragino mincho pron", &["Hiragino Mincho ProN"]),
    ("ヒラギノ明朝", &["Hiragino Mincho ProN"]),
    ("meiryo", &["Meiryo", "Meiryo UI"]),
    ("メイリオ", &["Meiryo", "Meiryo UI"]),
];

/// Trailing style words accepted in a family name (e.g. `"Noto Sans CJK JP Bold"`) and their CSS
/// numeric weights.
const WEIGHT_SUFFIXES: &[(&str, u16)] = &[
    ("thin", 100),
    ("extralight", 200),
    ("ultralight", 200),
    ("light", 300),
    ("demilight", 350),
    ("semilight", 350),
    ("regular", 400),
    ("normal", 400),
    ("book", 400),
    ("medium", 500),
    ("semibold", 600),
    ("demibold", 600),
    ("bold", 700),
    ("extrabold", 800),
    ("ultrabold", 800),
    ("black", 900),
    ("heavy", 900),
];

/// Errors returned while discovering or loading fonts from [`FontCatalog`].
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum FontCatalogError {
    #[error(
        "文字を描くための書体が見つかりません（探した場所: {searched}）。\
         日本語の書体を導入してください（Ubuntu: sudo apt install fonts-noto-cjk）。"
    )]
    NoFontsFound { searched: String },

    #[error("Font catalog lock poisoned: {0}")]
    LockPoisoned(&'static str),

    #[error("Font file could not be read")]
    FaceDataUnavailable,

    #[error("Font file could not be parsed: {0}")]
    FaceParseFailed(String),
}

/// Concrete font resolution outcome shared by Photo text layers and Timeline subtitles.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontResolution {
    /// Original font family string requested by the layer or subtitle style.
    pub requested_family: String,
    /// Canonical family name of the concrete primary face selected.
    pub resolved_family: String,
    /// Concrete font file path on disk (when loaded from a filesystem font).
    pub resolved_path: Option<PathBuf>,
    /// Face index inside a TTC/OTC font collection (`0` for single-face files).
    pub resolved_face_index: u32,
    /// Concrete weight of the resolved primary face (e.g. `400`, `700`).
    pub resolved_weight: u16,
    /// `true` when the requested family (or its generic group / cross-platform alias) could not be
    /// matched and resolution fell back to a substitute family.
    pub fell_back: bool,
    /// Deduplicated non-control, non-whitespace characters from `sample_text` that no face in the
    /// resolved fallback chain can render.
    pub missing_glyphs: Vec<char>,
    /// Ordered concrete faces in the backing `fontdb::Database`: `[primary, fallback_1, ...]`.
    face_ids: Vec<ID>,
}

impl FontResolution {
    /// Ordered concrete `fontdb::ID` chain (`[primary, fallback_1, ...]`).
    pub(crate) fn face_ids(&self) -> &[ID] {
        &self.face_ids
    }

    /// Returns `true` when either a substitute font family was used or any character
    /// in the sample text could not be rendered by the resolved font chain.
    pub fn has_warnings(&self) -> bool {
        self.fell_back || !self.missing_glyphs.is_empty()
    }

    /// Builds actionable Japanese warning messages describing any font fallback
    /// and/or unrenderable characters detected during resolution.
    pub fn warning_messages_ja(&self) -> Vec<String> {
        let mut warnings = Vec::new();
        if self.fell_back {
            if self.requested_family.trim().is_empty() {
                warnings.push(format!(
                    "書体が未指定のため「{}」で代替描画されます。",
                    self.resolved_family
                ));
            } else {
                warnings.push(format!(
                    "指定書体「{}」が見つからないため「{}」で代替描画されます。",
                    self.requested_family, self.resolved_family
                ));
            }
        }
        if !self.missing_glyphs.is_empty() {
            warnings.push(format!(
                "描画できない文字が含まれています: {}",
                format_missing_glyphs_display(&self.missing_glyphs)
            ));
        }
        warnings
    }
}

/// Formats missing characters with Unicode codepoints so invisible/PUA glyphs remain
/// clearly identifiable in CLI, MCP, and GUI warnings.
pub fn format_missing_glyphs_display(missing_glyphs: &[char]) -> String {
    const MAX_DISPLAY: usize = 16;
    let shown: Vec<String> = missing_glyphs
        .iter()
        .take(MAX_DISPLAY)
        .map(|&ch| format!("{ch} (U+{:04X})", u32::from(ch)))
        .collect();
    if missing_glyphs.len() > MAX_DISPLAY {
        format!(
            "{} ほか {} 文字",
            shown.join(", "),
            missing_glyphs.len() - MAX_DISPLAY
        )
    } else {
        shown.join(", ")
    }
}

/// Shared font bytes and collection index ready for `usvg::FontData` or other consumers.
#[derive(Clone)]
pub struct SharedFontBytes {
    pub data: Arc<dyn AsRef<[u8]> + Send + Sync>,
    pub index: u32,
}

struct CachedSharedCatalog {
    env_dirs: Option<OsString>,
    catalog: Arc<FontCatalog>,
}

#[derive(Clone)]
struct CachedFamilyResolution {
    resolved_family: String,
    resolved_path: Option<PathBuf>,
    resolved_face_index: u32,
    resolved_weight: u16,
    fell_back: bool,
    face_ids: Vec<ID>,
}

static SHARED_CATALOG: Mutex<Option<CachedSharedCatalog>> = Mutex::new(None);
static NEXT_CATALOG_ID: AtomicU64 = AtomicU64::new(1);

/// Single process-wide font database and deterministic resolver shared across features.
///
/// The shared instance is cached only once at least one font face is found and tracks the
/// `SHITATEYA_FONT_DIRS` value it was built with, so installing fonts after a failed attempt takes
/// effect immediately without restarting the app.
pub struct FontCatalog {
    id: u64,
    db: Database,
    resolved_families: Mutex<HashMap<(String, Option<u16>), CachedFamilyResolution>>,
    ab_glyph_faces: Mutex<HashMap<ID, Arc<FontVec>>>,
    raw_faces: Mutex<HashMap<ID, SharedFontBytes>>,
}

impl FontCatalog {
    /// Returns a lightweight non-zero fingerprint for the currently cached shared catalog if
    /// it matches the current `SHITATEYA_FONT_DIRS` environment, or `0` if not yet loaded or
    /// invalidated by an environment change.
    pub fn shared_fingerprint() -> u64 {
        let current_env = std::env::var_os(FONT_DIRS_ENV);
        let Ok(slot) = SHARED_CATALOG.lock() else {
            return 0;
        };
        match slot.as_ref() {
            Some(cached) if cached.env_dirs == current_env => cached.catalog.id,
            _ => 0,
        }
    }

    /// Returns the process-wide shared [`FontCatalog`], loading it on first use (or reloading if
    /// `SHITATEYA_FONT_DIRS` changed or a previous load found zero fonts).
    pub fn shared() -> Result<Arc<Self>, FontCatalogError> {
        let current_env = std::env::var_os(FONT_DIRS_ENV);
        let mut slot = SHARED_CATALOG
            .lock()
            .map_err(|_| FontCatalogError::LockPoisoned("shared catalog"))?;
        if let Some(cached) = slot.as_ref() {
            if cached.env_dirs == current_env {
                return Ok(Arc::clone(&cached.catalog));
            }
        }
        let catalog = Arc::new(Self::load_with_env(current_env.as_deref())?);
        *slot = Some(CachedSharedCatalog {
            env_dirs: current_env,
            catalog: Arc::clone(&catalog),
        });
        Ok(catalog)
    }

    /// Loads a fresh [`FontCatalog`] from `SHITATEYA_FONT_DIRS` (when set) or system font paths.
    pub fn load() -> Result<Self, FontCatalogError> {
        let current_env = std::env::var_os(FONT_DIRS_ENV);
        Self::load_with_env(current_env.as_deref())
    }

    /// Loads a fresh [`FontCatalog`] exclusively from the provided directories.
    pub fn load_from_dirs(dirs: &[PathBuf]) -> Result<Self, FontCatalogError> {
        let mut db = Database::new();
        for dir in dirs {
            db.load_fonts_dir(dir);
        }
        if db.is_empty() {
            let searched = dirs
                .iter()
                .map(|dir| dir.display().to_string())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(FontCatalogError::NoFontsFound { searched });
        }
        Ok(Self::from_database(db))
    }

    fn load_with_env(raw_env: Option<&std::ffi::OsStr>) -> Result<Self, FontCatalogError> {
        let mut db = Database::new();
        let override_dirs = raw_env.map(|raw| {
            std::env::split_paths(raw)
                .filter(|dir| !dir.as_os_str().is_empty())
                .collect::<Vec<PathBuf>>()
        });
        match &override_dirs {
            Some(dirs) => {
                for dir in dirs {
                    db.load_fonts_dir(dir);
                }
            }
            None => db.load_system_fonts(),
        }
        if db.is_empty() {
            let searched = match override_dirs {
                Some(dirs) => format!(
                    "{FONT_DIRS_ENV} で指定された場所（{}）",
                    dirs.iter()
                        .map(|dir| dir.display().to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                None => "端末に導入された書体".to_string(),
            };
            return Err(FontCatalogError::NoFontsFound { searched });
        }
        Ok(Self::from_database(db))
    }

    fn from_database(mut db: Database) -> Self {
        if let Some(family) = first_installed_family(&db, SANS_FAMILIES) {
            db.set_sans_serif_family(family);
        }
        if let Some(family) = first_installed_family(&db, SERIF_FAMILIES) {
            db.set_serif_family(family);
        }
        if let Some(family) = first_installed_family(&db, MONO_FAMILIES) {
            db.set_monospace_family(family);
        }
        Self {
            id: NEXT_CATALOG_ID.fetch_add(1, Ordering::Relaxed),
            db,
            resolved_families: Mutex::new(HashMap::new()),
            ab_glyph_faces: Mutex::new(HashMap::new()),
            raw_faces: Mutex::new(HashMap::new()),
        }
    }

    /// Resolves `requested_family` (including optional trailing weight suffix, generic aliases,
    /// cross-platform aliases, and deterministic style-preserving fallbacks) into a concrete
    /// [`FontResolution`].
    pub fn resolve(
        &self,
        requested_family: &str,
        sample_text: Option<&str>,
    ) -> Result<FontResolution, FontCatalogError> {
        self.resolve_with_weight(requested_family, None, sample_text)
    }

    /// Resolves `requested_family` with an optional target numeric CSS `preferred_weight`
    /// (`100..=900`). When `requested_family` itself carries an explicit weight suffix (such as
    /// `"Hiragino Sans Bold"`), that suffix takes precedence; otherwise `preferred_weight` drives
    /// weight selection across direct, alias, generic, and fallback queries.
    pub fn resolve_with_weight(
        &self,
        requested_family: &str,
        preferred_weight: Option<u16>,
        sample_text: Option<&str>,
    ) -> Result<FontResolution, FontCatalogError> {
        let requested = requested_family.trim();
        let normalized_weight = preferred_weight.map(|w| w.clamp(100, 900));
        let cached = self.resolve_family_cached(requested, normalized_weight)?;
        let missing_glyphs = match sample_text {
            Some(text) => self.collect_missing_glyphs(text, &cached.face_ids),
            None => Vec::new(),
        };

        Ok(FontResolution {
            requested_family: requested.to_string(),
            resolved_family: cached.resolved_family,
            resolved_path: cached.resolved_path,
            resolved_face_index: cached.resolved_face_index,
            resolved_weight: cached.resolved_weight,
            fell_back: cached.fell_back,
            missing_glyphs,
            face_ids: cached.face_ids,
        })
    }

    fn resolve_family_cached(
        &self,
        requested: &str,
        preferred_weight: Option<u16>,
    ) -> Result<CachedFamilyResolution, FontCatalogError> {
        let cache_key = (requested.to_string(), preferred_weight);
        {
            let cache = self
                .resolved_families
                .lock()
                .map_err(|_| FontCatalogError::LockPoisoned("resolved family cache"))?;
            if let Some(hit) = cache.get(&cache_key) {
                return Ok(hit.clone());
            }
        }

        let fallback_weight = preferred_weight.unwrap_or(DEFAULT_FONT_WEIGHT);

        // Try exact family match first so families whose own name ends with a weight word
        // (such as "STHeiti Light") are matched verbatim before stripping suffixes.
        let exact_non_generic =
            if requested.is_empty() || generic_family_chain(&requested.to_lowercase()).is_some() {
                None
            } else {
                self.query_family(requested, fallback_weight)
            };

        let (base_family, requested_weight) = if exact_non_generic.is_some() {
            (requested, fallback_weight)
        } else {
            let (stem, suffix_weight) = split_weight_suffix(requested);
            (stem, suffix_weight.unwrap_or(fallback_weight))
        };

        let base_lowered = base_family.to_lowercase();
        let generic = generic_family_chain(&base_lowered);
        let style_chain = infer_style_chain(&base_lowered);

        let mut face_ids: Vec<ID> = Vec::new();
        let mut fell_back = false;

        if let Some(generic_chain) = generic {
            let mut matched_generic = false;
            for name in generic_chain {
                if let Some(id) = self.query_family(name, requested_weight) {
                    face_ids.push(id);
                    matched_generic = true;
                }
            }
            if !matched_generic {
                fell_back = true;
            }
        } else {
            let direct = exact_non_generic
                .or_else(|| {
                    if !base_family.is_empty() {
                        self.query_family(base_family, requested_weight)
                    } else {
                        None
                    }
                })
                .or_else(|| self.query_alias(base_lowered.as_str(), requested_weight));
            match direct {
                Some(id) => face_ids.push(id),
                None => fell_back = true,
            }
        }

        for name in style_chain.iter().chain(SANS_FAMILIES.iter()) {
            if let Some(id) = self.query_family(name, requested_weight) {
                face_ids.push(id);
            }
        }

        if face_ids.is_empty() {
            if let Some(first_face) = self.db.faces().next() {
                face_ids.push(first_face.id);
                fell_back = true;
            }
        }

        let mut seen_ids = HashSet::new();
        face_ids.retain(|id| seen_ids.insert(*id));

        let primary_id = *face_ids
            .first()
            .ok_or_else(|| FontCatalogError::NoFontsFound {
                searched: "読み込み済み書体一覧".to_string(),
            })?;
        let primary_face = self
            .db
            .face(primary_id)
            .ok_or(FontCatalogError::FaceDataUnavailable)?;

        let resolved = CachedFamilyResolution {
            resolved_family: primary_family_name(primary_face),
            resolved_path: face_path(&primary_face.source),
            resolved_face_index: primary_face.index,
            resolved_weight: primary_face.weight.0,
            fell_back,
            face_ids,
        };
        let mut cache = self
            .resolved_families
            .lock()
            .map_err(|_| FontCatalogError::LockPoisoned("resolved family cache"))?;
        cache.insert(cache_key, resolved.clone());
        Ok(resolved)
    }

    /// Loads and caches `ab_glyph::FontVec` instances for every face in `face_ids`.
    pub(crate) fn load_ab_glyph_faces(
        &self,
        face_ids: &[ID],
    ) -> Result<Vec<Arc<FontVec>>, FontCatalogError> {
        face_ids
            .iter()
            .map(|&id| self.load_ab_glyph_face(id))
            .collect()
    }

    /// Loads and caches a single `ab_glyph::FontVec` by `fontdb::ID`.
    pub(crate) fn load_ab_glyph_face(&self, id: ID) -> Result<Arc<FontVec>, FontCatalogError> {
        let mut loaded = self
            .ab_glyph_faces
            .lock()
            .map_err(|_| FontCatalogError::LockPoisoned("ab_glyph face cache"))?;
        if let Some(font) = loaded.get(&id) {
            return Ok(Arc::clone(font));
        }
        let font = self
            .db
            .with_face_data(id, |data, index| {
                FontVec::try_from_vec_and_index(data.to_vec(), index)
            })
            .ok_or(FontCatalogError::FaceDataUnavailable)?
            .map_err(|err| FontCatalogError::FaceParseFailed(err.to_string()))?;
        let font = Arc::new(font);
        loaded.insert(id, Arc::clone(&font));
        Ok(font)
    }

    /// Loads and caches raw font bytes + face index for `usvg::FontResolver::load`.
    pub(crate) fn load_face_bytes(&self, id: ID) -> Result<SharedFontBytes, FontCatalogError> {
        let mut cache = self
            .raw_faces
            .lock()
            .map_err(|_| FontCatalogError::LockPoisoned("raw face cache"))?;
        if let Some(bytes) = cache.get(&id) {
            return Ok(bytes.clone());
        }
        let loaded = match self
            .db
            .face_source(id)
            .ok_or(FontCatalogError::FaceDataUnavailable)?
        {
            (Source::Binary(data), index) | (Source::SharedFile(_, data), index) => {
                SharedFontBytes { data, index }
            }
            (Source::File(_), _) => self
                .db
                .with_face_data(id, |data, index| SharedFontBytes {
                    data: Arc::new(data.to_vec()),
                    index,
                })
                .ok_or(FontCatalogError::FaceDataUnavailable)?,
        };
        cache.insert(id, loaded.clone());
        Ok(loaded)
    }

    /// Returns whether `id` provides a non-missing glyph for `ch`.
    pub(crate) fn face_has_char(&self, id: ID, ch: char) -> bool {
        self.load_ab_glyph_face(id)
            .map(|face| face.glyph_id(ch).0 != 0)
            .unwrap_or(false)
    }

    fn collect_missing_glyphs(&self, text: &str, face_ids: &[ID]) -> Vec<char> {
        let mut seen = HashSet::new();
        let mut missing = Vec::new();
        for ch in text.chars() {
            if ch.is_control() || ch.is_whitespace() || !seen.insert(ch) {
                continue;
            }
            if !face_ids.iter().any(|&id| self.face_has_char(id, ch)) {
                missing.push(ch);
            }
        }
        missing
    }

    fn query_alias(&self, lowered_name: &str, weight: u16) -> Option<ID> {
        let candidates = FAMILY_ALIASES
            .iter()
            .find(|(alias, _)| *alias == lowered_name)
            .map(|(_, candidates)| *candidates)?;
        candidates
            .iter()
            .find_map(|candidate| self.query_family(candidate, weight))
    }

    fn query_family(&self, name: &str, weight: u16) -> Option<ID> {
        let canonical = self.db.faces().find_map(|face| {
            face.families
                .iter()
                .find(|(family, _)| family.eq_ignore_ascii_case(name))
                .map(|(family, _)| family.clone())
        })?;
        self.db.query(&Query {
            families: &[Family::Name(&canonical)],
            weight: Weight(weight),
            stretch: Stretch::Normal,
            style: Style::Normal,
        })
    }
}

fn first_installed_family(db: &Database, candidates: &[&str]) -> Option<String> {
    candidates.iter().find_map(|candidate| {
        db.faces().find_map(|face| {
            face.families
                .iter()
                .find(|(family, _)| family.eq_ignore_ascii_case(candidate))
                .map(|(family, _)| family.clone())
        })
    })
}

fn generic_family_chain(lowered: &str) -> Option<&'static [&'static str]> {
    match lowered {
        "sans" | "sans-serif" | "sans serif" | "gothic" | "ゴシック" => Some(SANS_FAMILIES),
        "serif" | "mincho" | "明朝" => Some(SERIF_FAMILIES),
        "mono" | "monospace" => Some(MONO_FAMILIES),
        _ => None,
    }
}

fn infer_style_chain(lowered: &str) -> &'static [&'static str] {
    let serif_like = ["serif", "mincho", "明朝"]
        .iter()
        .any(|word| lowered.contains(word))
        && !lowered.contains("sans");
    if serif_like {
        return SERIF_FAMILIES;
    }
    let mono_like = ["mono", "courier", "menlo", "consolas", "inconsolata"]
        .iter()
        .any(|word| lowered.contains(word));
    if mono_like {
        return MONO_FAMILIES;
    }
    SANS_FAMILIES
}

fn split_weight_suffix(name: &str) -> (&str, Option<u16>) {
    let Some((stem, last)) = name.rsplit_once(' ') else {
        return (name, None);
    };
    let compact = last.to_lowercase().replace('-', "");
    let Some((_, weight)) = WEIGHT_SUFFIXES.iter().find(|(word, _)| *word == compact) else {
        return (name, None);
    };
    let trimmed_stem = stem.trim();
    if trimmed_stem.is_empty() {
        return (name, None);
    }
    (trimmed_stem, Some(*weight))
}

fn primary_family_name(face: &FaceInfo) -> String {
    face.families
        .iter()
        .find(|(_, lang)| *lang == Language::English_UnitedStates)
        .or_else(|| face.families.first())
        .map(|(name, _)| name.clone())
        .unwrap_or_else(|| face.post_script_name.clone())
}

fn face_path(source: &Source) -> Option<PathBuf> {
    match source {
        Source::File(path) | Source::SharedFile(path, _) => Some(path.clone()),
        Source::Binary(_) => None,
    }
}
