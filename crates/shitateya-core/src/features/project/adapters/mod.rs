use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::features::project::application::ports::{
    ClockPort, IdGeneratorPort, ProjectRepositoryPort, PsdImporterPort,
};
use crate::features::project::domain::{
    BlendMode, ColorAdjustment, Layer, LayerKind, ProjectDocument, ProjectError, ProjectHistory,
};

pub struct InMemoryProjectRepository {
    store: RwLock<HashMap<String, ProjectHistory>>,
}

impl Default for InMemoryProjectRepository {
    fn default() -> Self {
        Self {
            store: RwLock::new(HashMap::new()),
        }
    }
}

impl ProjectRepositoryPort for InMemoryProjectRepository {
    fn save_history(&self, history: ProjectHistory) -> Result<(), ProjectError> {
        let mut guard = self
            .store
            .write()
            .map_err(|_| ProjectError::Storage("Project store lock poisoned".to_string()))?;
        guard.insert(history.current().id.clone(), history);
        Ok(())
    }

    fn load_history(&self, project_id: &str) -> Result<ProjectHistory, ProjectError> {
        let guard = self
            .store
            .read()
            .map_err(|_| ProjectError::Storage("Project store lock poisoned".to_string()))?;
        guard
            .get(project_id)
            .cloned()
            .ok_or_else(|| ProjectError::NotFound(project_id.to_string()))
    }

    fn save_document_to_path(
        &self,
        document: &ProjectDocument,
        path: &str,
    ) -> Result<(), ProjectError> {
        let target = Path::new(path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|err| ProjectError::Storage(format!("Create dir failed: {err}")))?;
            }
        }
        let json = serde_json::to_string_pretty(document)
            .map_err(|err| ProjectError::Storage(format!("Serialize failed: {err}")))?;
        fs::write(target, json).map_err(|err| ProjectError::Storage(format!("Write failed: {err}")))
    }

    fn load_document_from_path(&self, path: &str) -> Result<ProjectDocument, ProjectError> {
        let content = fs::read_to_string(path)
            .map_err(|err| ProjectError::Storage(format!("Read failed: {err}")))?;
        serde_json::from_str(&content)
            .map_err(|err| ProjectError::Storage(format!("Deserialize failed: {err}")))
    }

    fn list_project_ids(&self) -> Result<Vec<String>, ProjectError> {
        let guard = self
            .store
            .read()
            .map_err(|_| ProjectError::Storage("Project store lock poisoned".to_string()))?;
        let mut ids: Vec<String> = guard.keys().cloned().collect();
        ids.sort();
        Ok(ids)
    }
}

pub struct WalkingSkeletonPsdImporter {
    counter: AtomicU32,
}

impl Default for WalkingSkeletonPsdImporter {
    fn default() -> Self {
        Self {
            counter: AtomicU32::new(1),
        }
    }
}

impl PsdImporterPort for WalkingSkeletonPsdImporter {
    fn import_layers(&self, psd_path: &str) -> Result<Vec<Layer>, ProjectError> {
        let path = Path::new(psd_path);
        let is_psd = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("psd"));
        if !is_psd {
            return Err(ProjectError::PsdImport(format!(
                "Expected a .psd file path, got: {psd_path}"
            )));
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Imported PSD");
        let seq = self.counter.fetch_add(1, Ordering::Relaxed);
        Ok(vec![Layer {
            id: format!("psd_layer_{seq}"),
            name: format!("{stem} (PSD)"),
            kind: LayerKind::Image,
            visible: true,
            opacity: 1.0,
            blend_mode: BlendMode::Normal,
            source_path: Some(psd_path.to_string()),
            adjustment: ColorAdjustment::default(),
            locked: false,
        }])
    }
}

#[derive(Default)]
pub struct SystemClock;

impl ClockPort for SystemClock {
    fn now_iso8601(&self) -> String {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|dur| dur.as_secs())
            .unwrap_or(0);
        format_unix_secs_iso8601(secs)
    }
}

fn format_unix_secs_iso8601(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil-from-days algorithm (UTC, proleptic Gregorian)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub struct SequentialIdGenerator {
    counter: AtomicU32,
}

impl Default for SequentialIdGenerator {
    fn default() -> Self {
        Self {
            counter: AtomicU32::new(1),
        }
    }
}

impl IdGeneratorPort for SequentialIdGenerator {
    fn next_id(&self, prefix: &str) -> String {
        let next = self.counter.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}_{next:04}")
    }
}
