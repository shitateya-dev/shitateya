//! Timeline EDL (CMX 3600) and FCPXML 1.11 interchange MCP tools.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::timeline::domain::{
    InterchangeExportOptions, InterchangeImportOptions, InterchangeSummary, RationalFps,
    TimelineInterchangeFormat, MAX_INTERCHANGE_BYTES,
};

use super::args::{opt_bool, opt_str, project_bundle_response, required_str, strict_unsigned};
use super::ShitateyaMcpExecutor;

static TEMP_INTERCHANGE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_TEMP_ATTEMPTS: usize = 1024;

struct TempInterchangeGuard {
    path: PathBuf,
    armed: bool,
}

impl Drop for TempInterchangeGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "export_timeline_interchange" => {
            executor.tool_export_timeline_interchange(project_path, args)
        }
        "import_timeline_interchange" => {
            executor.tool_import_timeline_interchange(project_path, args)
        }
        _ => return None,
    })
}

fn read_bounded_interchange_file(path_str: &str) -> Result<String, AgentBridgeError> {
    let path = Path::new(path_str);
    let meta = fs::symlink_metadata(path).map_err(|err| {
        AgentBridgeError::InvalidRequest(format!(
            "入力ファイル '{path_str}' の情報を取得できません: {err}"
        ))
    })?;
    if !meta.file_type().is_file() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "入力パス '{path_str}' は通常ファイルではありません"
        )));
    }
    if meta.len() > MAX_INTERCHANGE_BYTES as u64 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "入力ファイル '{path_str}' のサイズ ({} bytes) が上限 ({MAX_INTERCHANGE_BYTES} bytes) を超えています",
            meta.len()
        )));
    }
    let file = fs::File::open(path).map_err(|err| {
        AgentBridgeError::InvalidRequest(format!("入力ファイル '{path_str}' を開けません: {err}"))
    })?;
    let opened_meta = file.metadata().map_err(|err| {
        AgentBridgeError::InvalidRequest(format!(
            "入力ファイル '{path_str}' の属性を確認できません: {err}"
        ))
    })?;
    if !opened_meta.file_type().is_file() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "入力パス '{path_str}' は通常ファイルではありません"
        )));
    }
    let mut bytes = Vec::new();
    file.take((MAX_INTERCHANGE_BYTES as u64) + 1)
        .read_to_end(&mut bytes)
        .map_err(|err| {
            AgentBridgeError::InvalidRequest(format!(
                "入力ファイル '{path_str}' を読み込めません: {err}"
            ))
        })?;
    if bytes.len() > MAX_INTERCHANGE_BYTES {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "入力ファイル '{path_str}' のサイズが上限 ({MAX_INTERCHANGE_BYTES} bytes) を超えています"
        )));
    }
    String::from_utf8(bytes).map_err(|_| {
        AgentBridgeError::InvalidRequest(format!(
            "入力ファイル '{path_str}' は有効な UTF-8 テキストではありません"
        ))
    })
}

fn write_interchange_atomically(target: &Path, content: &str) -> Result<(), AgentBridgeError> {
    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("timeline.edl");
    let pid = std::process::id();
    let (mut guard, mut file) = (|| {
        for _ in 0..MAX_TEMP_ATTEMPTS {
            let seq = TEMP_INTERCHANGE_SEQ.fetch_add(1, Ordering::Relaxed);
            let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}"));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => {
                    return Ok((
                        TempInterchangeGuard {
                            path: candidate,
                            armed: true,
                        },
                        file,
                    ));
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(AgentBridgeError::SyncFailure(format!(
                        "出力先一時ファイルを作成できませんでした '{}': {err}",
                        target.display()
                    )));
                }
            }
        }
        Err(AgentBridgeError::SyncFailure(format!(
            "出力先一時ファイルの確保に失敗しました '{}'",
            target.display()
        )))
    })()?;

    file.write_all(content.as_bytes())
        .and_then(|()| file.flush())
        .map_err(|err| {
            AgentBridgeError::SyncFailure(format!(
                "交換ファイルの書き込みに失敗しました '{}': {err}",
                target.display()
            ))
        })?;
    drop(file);
    fs::rename(&guard.path, target).map_err(|err| {
        AgentBridgeError::SyncFailure(format!(
            "交換ファイルの配置に失敗しました '{}': {err}",
            target.display()
        ))
    })?;
    guard.armed = false;
    Ok(())
}

fn summary_json(summary: &InterchangeSummary) -> Value {
    json!({
        "format": summary.format.as_str(),
        "title": summary.title,
        "fps": {
            "num": summary.fps.num,
            "den": summary.fps.den,
        },
        "drop_frame": summary.drop_frame,
        "video_track_count": summary.video_track_count,
        "audio_track_count": summary.audio_track_count,
        "clip_count": summary.clip_count,
        "marker_count": summary.marker_count,
        "transition_count": summary.transition_count,
        "speed_modified_count": summary.speed_modified_count,
        "warnings": summary.warnings,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_export_timeline_interchange(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let format_raw = required_str(args, "format")?;
        let format = TimelineInterchangeFormat::parse_strict(format_raw)
            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
        let title = opt_str(args, "title")?.map(ToString::to_string);
        let include_audio = opt_bool(args, "include_audio")?.unwrap_or(true);
        let include_markers = opt_bool(args, "include_markers")?.unwrap_or(true);
        let start_timecode_frame = strict_unsigned(args, "start_timecode_frame")?.unwrap_or(0);
        let output_path = opt_str(args, "output_path")?;

        let project_id = self.ensure_loaded(project_path)?;
        let options = InterchangeExportOptions {
            title,
            include_audio,
            include_markers,
            start_timecode_frame,
        };
        let exported = self
            .app
            .export_timeline_interchange(&project_id, format, &options)
            .map_err(|err| self.map_core_error(&project_id, err))?;

        let written_path = if let Some(out_path) = output_path {
            if out_path.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "output_path を空にすることはできません".to_string(),
                ));
            }
            write_interchange_atomically(Path::new(out_path), &exported.content)?;
            Some(out_path.to_string())
        } else {
            None
        };

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "format": format.as_str(),
            "output_path": written_path,
            "byte_size": exported.content.len(),
            "content": exported.content,
            "summary": summary_json(&exported.summary),
        }))
    }

    fn tool_import_timeline_interchange(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let format_raw = required_str(args, "format")?;
        let format = TimelineInterchangeFormat::parse_strict(format_raw)
            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
        let content_arg = opt_str(args, "content")?;
        let input_path_arg = opt_str(args, "input_path")?;
        if content_arg.is_some() && input_path_arg.is_some() {
            return Err(AgentBridgeError::InvalidRequest(
                "'content' と 'input_path' は同時に指定できません。どちらか一方のみ指定してください"
                    .to_string(),
            ));
        }
        let raw_content = if let Some(text) = content_arg {
            text.to_string()
        } else if let Some(path) = input_path_arg {
            read_bounded_interchange_file(path)?
        } else {
            return Err(AgentBridgeError::InvalidRequest(
                "'content' または 'input_path' のいずれかを指定してください".to_string(),
            ));
        };

        let replace_existing = opt_bool(args, "replace_existing")?.unwrap_or(false);
        let fps_num = strict_unsigned(args, "fps_num")?;
        let fps_den = strict_unsigned(args, "fps_den")?;
        let fallback_fps = match (fps_num, fps_den) {
            (Some(n), Some(d)) => {
                let nu = u32::try_from(n).map_err(|_| {
                    AgentBridgeError::InvalidRequest("fps_num が u32 範囲外です".to_string())
                })?;
                let de = u32::try_from(d).map_err(|_| {
                    AgentBridgeError::InvalidRequest("fps_den が u32 範囲外です".to_string())
                })?;
                Some(
                    RationalFps::new(nu, de)
                        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
                )
            }
            (Some(_), None) | (None, Some(_)) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "'fps_num' と 'fps_den' は両方セットで指定してください".to_string(),
                ));
            }
            (None, None) => None,
        };
        let drop_frame = opt_bool(args, "drop_frame")?;

        let project_id = self.ensure_loaded(project_path)?;
        let before = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let options = InterchangeImportOptions {
            replace_existing,
            fallback_fps,
            drop_frame,
        };
        let imported = self
            .app
            .import_timeline_interchange(&project_id, format, &raw_content, &options, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;

        let changed = imported.sequence != before;
        let mut resp = if changed {
            let (snapshot, timeline, saved_path) =
                self.persist_session(project_path, &project_id)?;
            project_bundle_response(&saved_path, &snapshot, &timeline)
        } else {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| self.map_core_error(&project_id, err))?;
            project_bundle_response(project_path, &snapshot, &imported.sequence)
        };
        if let Value::Object(ref mut map) = resp {
            map.insert("changed".to_string(), json!(changed));
            map.insert("summary".to_string(), summary_json(&imported.summary));
        }
        Ok(resp)
    }
}
