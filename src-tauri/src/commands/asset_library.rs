use std::sync::Arc;

use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetGeometrySpecs, AssetLibraryEntry, AssetLibraryKind,
    AssetLibraryQuery, SaveAssetToLibraryRequest, UpdateAssetLibraryEntryRequest,
    DEFAULT_ASSET_RATING,
};
use tauri::State;

use crate::commands::photo::{to_project_snapshot_dto, MEDIA_PROTOCOL_SCHEME};
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AppError, AssetCreationRecipeDto, AssetGeometrySpecsDto, AssetLibraryEntryDto,
    AssetLibraryKindDto, AssetLibraryQueryDto, ImportLibraryAssetResultDto,
    SaveAssetToLibraryRequestDto, UpdateAssetLibraryEntryRequestDto,
};

#[tauri::command]
#[specta::specta]
pub async fn list_asset_library_entries(
    state: State<'_, AppState>,
    query: Option<AssetLibraryQueryDto>,
) -> Result<Vec<AssetLibraryEntryDto>, AppError> {
    let core = Arc::clone(&state.core);
    let parsed_query = query.map(from_query_dto).unwrap_or_default();
    run_blocking(move || {
        let entries = core.search_asset_library(&parsed_query)?;
        Ok(entries.into_iter().map(to_entry_dto).collect())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn get_asset_library_entry(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<AssetLibraryEntryDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let entry = core.get_asset_library_entry(&entry_id)?;
        Ok(to_entry_dto(entry))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn save_asset_to_library(
    state: State<'_, AppState>,
    request: SaveAssetToLibraryRequestDto,
) -> Result<AssetLibraryEntryDto, AppError> {
    let core = Arc::clone(&state.core);
    let domain_req = SaveAssetToLibraryRequest {
        source_path: request.source_path,
        title: request.title,
        kind: request.kind.map(from_kind_dto),
        recipe: AssetCreationRecipe {
            language: request.language,
            script: request.script,
            prompt: request.prompt,
            quality_notes: request.quality_notes.unwrap_or_default(),
            style_summary: request.style_summary.unwrap_or_default(),
            tags: request.tags.unwrap_or_default(),
            rating: request.rating.unwrap_or(DEFAULT_ASSET_RATING),
        },
        source_project: request.source_project,
    };
    run_blocking(move || {
        let saved = core.save_asset_to_library(domain_req)?;
        Ok(to_entry_dto(saved))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn update_asset_library_entry(
    state: State<'_, AppState>,
    request: UpdateAssetLibraryEntryRequestDto,
) -> Result<AssetLibraryEntryDto, AppError> {
    let core = Arc::clone(&state.core);
    let domain_req = UpdateAssetLibraryEntryRequest {
        entry_id: request.entry_id,
        title: request.title,
        language: request.language,
        script: request.script,
        prompt: request.prompt,
        quality_notes: request.quality_notes,
        style_summary: request.style_summary,
        tags: request.tags,
        rating: request.rating,
    };
    run_blocking(move || {
        let updated = core.update_asset_library_entry(domain_req)?;
        Ok(to_entry_dto(updated))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_asset_library_entry(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<(), AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        core.delete_asset_library_entry(&entry_id)?;
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn import_library_asset_to_project(
    state: State<'_, AppState>,
    project_id: String,
    entry_id: String,
) -> Result<ImportLibraryAssetResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let (imported, snapshot) =
            core.import_library_asset_to_project(&project_id, &entry_id, "gui")?;
        Ok(ImportLibraryAssetResultDto {
            entry: to_entry_dto(imported.entry),
            imported_path: imported.imported_path,
            media_asset_id: imported.media_asset_id,
            snapshot: to_project_snapshot_dto(snapshot),
        })
    })
    .await
}

fn from_kind_dto(dto: AssetLibraryKindDto) -> AssetLibraryKind {
    match dto {
        AssetLibraryKindDto::Model3d => AssetLibraryKind::Model3d,
        AssetLibraryKindDto::Image => AssetLibraryKind::Image,
        AssetLibraryKindDto::Video => AssetLibraryKind::Video,
        AssetLibraryKindDto::Audio => AssetLibraryKind::Audio,
    }
}

fn to_kind_dto(kind: AssetLibraryKind) -> AssetLibraryKindDto {
    match kind {
        AssetLibraryKind::Model3d => AssetLibraryKindDto::Model3d,
        AssetLibraryKind::Image => AssetLibraryKindDto::Image,
        AssetLibraryKind::Video => AssetLibraryKindDto::Video,
        AssetLibraryKind::Audio => AssetLibraryKindDto::Audio,
    }
}

fn from_query_dto(dto: AssetLibraryQueryDto) -> AssetLibraryQuery {
    AssetLibraryQuery {
        text: dto.text,
        kind: dto.kind.map(from_kind_dto),
        tags: dto.tags.unwrap_or_default(),
        min_rating: dto.min_rating,
        limit: dto.limit.map(|n| n as usize),
    }
}

fn to_geometry_dto(spec: AssetGeometrySpecs) -> AssetGeometrySpecsDto {
    AssetGeometrySpecsDto {
        format: spec.format,
        vertex_count: spec.vertex_count,
        triangle_count: spec.triangle_count,
        material_count: spec.material_count,
        bounds_size: [
            f64::from(spec.bounds_size[0]),
            f64::from(spec.bounds_size[1]),
            f64::from(spec.bounds_size[2]),
        ],
        has_textures: spec.has_textures,
    }
}

fn to_recipe_dto(recipe: AssetCreationRecipe) -> AssetCreationRecipeDto {
    AssetCreationRecipeDto {
        language: recipe.language,
        script: recipe.script,
        prompt: recipe.prompt,
        quality_notes: recipe.quality_notes,
        style_summary: recipe.style_summary,
        tags: recipe.tags,
        rating: recipe.rating,
    }
}

fn to_entry_dto(entry: AssetLibraryEntry) -> AssetLibraryEntryDto {
    let thumbnail_uri = entry.thumbnail_rel_path.as_ref().map(|_| {
        format!(
            "{MEDIA_PROTOCOL_SCHEME}://localhost/library-thumb/{}",
            entry.id
        )
    });
    AssetLibraryEntryDto {
        id: entry.id,
        title: entry.title,
        kind: to_kind_dto(entry.kind),
        original_filename: entry.original_filename,
        stored_rel_path: entry.stored_rel_path,
        companion_rel_paths: entry.companion_rel_paths,
        thumbnail_rel_path: entry.thumbnail_rel_path,
        thumbnail_uri,
        file_size_bytes: entry.file_size_bytes as f64,
        geometry: entry.geometry.map(to_geometry_dto),
        recipe: to_recipe_dto(entry.recipe),
        created_at_iso: entry.created_at_iso,
        updated_at_iso: entry.updated_at_iso,
        used_in_projects: entry.used_in_projects,
    }
}
