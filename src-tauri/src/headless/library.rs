//! Cross-project Shared Asset Library MCP tools:
//! `save_to_asset_library`, `search_asset_library`, `get_asset_library_recipe`,
//! and `import_from_asset_library`.

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetLibraryError, AssetLibraryKind, AssetLibraryQuery,
    SaveAssetToLibraryRequest, DEFAULT_ASSET_RATING, MAX_ASSET_RATING, MIN_ASSET_RATING,
};

use super::args::{opt_str, opt_string_vec, opt_u32, project_bundle_response, required_str};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "save_to_asset_library" => executor.tool_save_to_asset_library(args),
        "search_asset_library" => executor.tool_search_asset_library(args),
        "get_asset_library_recipe" => executor.tool_get_asset_library_recipe(args),
        _ => return None,
    })
}

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "import_from_asset_library" => executor.tool_import_from_asset_library(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_save_to_asset_library(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let source_path = required_str(args, "source_path")?.to_string();
        let title = required_str(args, "title")?.to_string();
        let kind = match opt_str(args, "kind")? {
            Some(raw) if !raw.trim().is_empty() => Some(parse_asset_kind(raw)?),
            _ => None,
        };
        let rating = match opt_u32(args, "rating")? {
            Some(v) if (u32::from(MIN_ASSET_RATING)..=u32::from(MAX_ASSET_RATING)).contains(&v) => {
                v as u8
            }
            Some(v) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'rating' must be within {MIN_ASSET_RATING}..={MAX_ASSET_RATING}, got {v}"
                )));
            }
            None => DEFAULT_ASSET_RATING,
        };

        let request = SaveAssetToLibraryRequest {
            source_path,
            title,
            kind,
            recipe: AssetCreationRecipe {
                language: opt_str(args, "language")?.map(str::to_string),
                script: opt_str(args, "script")?.map(str::to_string),
                prompt: opt_str(args, "prompt")?.map(str::to_string),
                quality_notes: opt_str(args, "quality_notes")?
                    .unwrap_or_default()
                    .to_string(),
                style_summary: opt_str(args, "style_summary")?
                    .unwrap_or_default()
                    .to_string(),
                tags: opt_string_vec(args, "tags")?,
                rating,
            },
            source_project: opt_str(args, "source_project")?.map(str::to_string),
        };

        let entry = self
            .app
            .save_asset_to_library(request)
            .map_err(map_library_error)?;
        let stored_asset_path = self
            .app
            .resolve_asset_library_asset_path(&entry)
            .map_err(map_library_error)?;
        let thumbnail_path = self
            .app
            .resolve_asset_library_thumbnail_path(&entry)
            .map_err(map_library_error)?;

        Ok(json!({
            "entry_id": entry.id,
            "entry": entry,
            "stored_asset_path": stored_asset_path,
            "thumbnail_path": thumbnail_path,
        }))
    }

    fn tool_search_asset_library(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let kind = match opt_str(args, "kind")? {
            Some(raw) if !raw.trim().is_empty() => Some(parse_asset_kind(raw)?),
            _ => None,
        };
        let min_rating = match opt_u32(args, "min_rating")? {
            Some(v) if (u32::from(MIN_ASSET_RATING)..=u32::from(MAX_ASSET_RATING)).contains(&v) => {
                Some(v as u8)
            }
            Some(v) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'min_rating' must be within {MIN_ASSET_RATING}..={MAX_ASSET_RATING}, got {v}"
                )));
            }
            None => None,
        };
        let limit = match opt_u32(args, "limit")? {
            Some(0) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "parameter 'limit' must be >= 1".to_string(),
                ));
            }
            Some(n) => Some(n as usize),
            None => None,
        };

        let query = AssetLibraryQuery {
            text: opt_str(args, "text")?.map(str::to_string),
            kind,
            tags: opt_string_vec(args, "tags")?,
            min_rating,
            limit,
        };

        let entries = self
            .app
            .search_asset_library(&query)
            .map_err(map_library_error)?;

        Ok(json!({
            "count": entries.len(),
            "entries": entries,
        }))
    }

    fn tool_get_asset_library_recipe(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let entry_id = required_str(args, "entry_id")?;
        let entry = self
            .app
            .get_asset_library_entry(entry_id)
            .map_err(map_library_error)?;
        let stored_asset_path = self
            .app
            .resolve_asset_library_asset_path(&entry)
            .map_err(map_library_error)?;
        let thumbnail_path = self
            .app
            .resolve_asset_library_thumbnail_path(&entry)
            .map_err(map_library_error)?;

        Ok(json!({
            "entry_id": entry.id,
            "entry": entry,
            "recipe": entry.recipe,
            "geometry": entry.geometry,
            "stored_asset_path": stored_asset_path,
            "thumbnail_path": thumbnail_path,
        }))
    }

    fn tool_import_from_asset_library(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let entry_id = required_str(args, "entry_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        let (imported, _) = self
            .app
            .import_library_asset_to_project(&project_id, entry_id, &self.source)
            .map_err(|err| match err {
                CoreError::AssetLibrary(_) => map_library_error(err),
                other => self.map_core_error(&project_id, other),
            })?;

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let media_asset = snapshot
            .document
            .media_pool
            .iter()
            .find(|asset| asset.id == imported.media_asset_id)
            .cloned();

        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("entry_id".to_string(), json!(imported.entry.id));
            map.insert("entry".to_string(), json!(imported.entry));
            map.insert("media_asset_id".to_string(), json!(imported.media_asset_id));
            map.insert("media_asset".to_string(), json!(media_asset));
            map.insert("imported_path".to_string(), json!(imported.imported_path));
        }
        Ok(resp)
    }
}

fn parse_asset_kind(raw: &str) -> Result<AssetLibraryKind, AgentBridgeError> {
    AssetLibraryKind::from_str_loose(raw).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "Invalid asset library kind '{raw}'; expected one of: model3d, image, video, audio"
        ))
    })
}

fn map_library_error(err: CoreError) -> AgentBridgeError {
    match err {
        CoreError::AssetLibrary(AssetLibraryError::NotFound(msg)) => {
            AgentBridgeError::InvalidRequest(format!("Asset library entry not found: {msg}"))
        }
        CoreError::AssetLibrary(AssetLibraryError::InvalidSpec(msg)) => {
            AgentBridgeError::InvalidRequest(msg)
        }
        other => AgentBridgeError::SyncFailure(other.to_string()),
    }
}
