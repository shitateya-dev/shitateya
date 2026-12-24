use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

const MIN_AUDIBLE_GAIN_DB: f64 = -59.5;
pub(crate) const MIN_VISIBLE_OPACITY: f64 = 0.001;

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreflightSeverity {
    Error,
    Warning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreflightIssueCode {
    MissingAsset,
    TrimExceedsSource,
    InvalidTimeRange,
    OverlappingSubtitles,
    NoAudibleAudio,
    InvisibleClip,
    FontFallback,
    MissingGlyphs,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreflightFontCheck {
    pub requested_family: String,
    pub resolved_family: String,
    pub fell_back: bool,
    #[serde(default)]
    pub missing_glyphs: Vec<char>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreflightIssue {
    pub severity: PreflightSeverity,
    pub code: PreflightIssueCode,
    pub target_id: String,
    pub message_ja: String,
    pub suggestion_ja: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_resolution: Option<PreflightFontCheck>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreflightReport {
    pub ok: bool,
    pub error_count: usize,
    pub warning_count: usize,
    pub issues: Vec<PreflightIssue>,
}

impl PreflightReport {
    pub fn from_issues(mut issues: Vec<PreflightIssue>) -> Self {
        issues.sort_by_key(|issue| match issue.severity {
            PreflightSeverity::Error => 0u8,
            PreflightSeverity::Warning => 1u8,
        });
        let error_count = issues
            .iter()
            .filter(|issue| issue.severity == PreflightSeverity::Error)
            .count();
        let warning_count = issues
            .iter()
            .filter(|issue| issue.severity == PreflightSeverity::Warning)
            .count();
        Self {
            ok: error_count == 0,
            error_count,
            warning_count,
            issues,
        }
    }

    pub fn is_clean(&self) -> bool {
        self.issues.is_empty()
    }

    pub fn has_code(&self, code: PreflightIssueCode) -> bool {
        self.issues.iter().any(|issue| issue.code == code)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreflightTrackKind {
    Video,
    AudioBgm,
    AudioAmbient,
    AudioSfx,
    Subtitle,
}

impl PreflightTrackKind {
    pub fn is_audio(self) -> bool {
        matches!(self, Self::AudioBgm | Self::AudioAmbient | Self::AudioSfx)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreflightMediaAsset {
    pub id: String,
    pub name: String,
    pub path: String,
    /// Known source duration in milliseconds for video/audio assets (`None` for stills).
    #[serde(default)]
    pub duration_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreflightLayer {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub source_path: Option<String>,
    #[serde(default)]
    pub font_check: Option<PreflightFontCheck>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreflightClip {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    #[serde(default)]
    pub source_in_ms: u32,
    /// Optional source media duration override when not registered in `media_pool`.
    #[serde(default)]
    pub source_duration_ms: Option<u32>,
    /// Normalized horizontal offset (`0.0` = centered, `±1.0` = shifted by 1 canvas width).
    #[serde(default)]
    pub pan_x: f64,
    /// Normalized vertical offset (`0.0` = centered, `±1.0` = shifted by 1 canvas height).
    #[serde(default)]
    pub pan_y: f64,
    /// Scale multiplier (`1.0` = 100%).
    #[serde(default = "default_one")]
    pub zoom: f64,
    /// Opacity within `[0.0, 1.0]`.
    #[serde(default = "default_one")]
    pub opacity: f64,
    /// Playback speed multiplier (`1.0` = normal speed).
    #[serde(default = "default_one")]
    pub speed: f64,
    #[serde(default)]
    pub muted: bool,
    /// Effective clip gain in dB (`0.0` = unity).
    #[serde(default)]
    pub volume_db: f64,
    /// Whether a video clip itself carries an audible embedded audio stream.
    #[serde(default)]
    pub has_embedded_audio: bool,
}

impl PreflightClip {
    pub fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        source_path: impl Into<String>,
        start_ms: u32,
        duration_ms: u32,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            source_path: source_path.into(),
            start_ms,
            duration_ms,
            source_in_ms: 0,
            source_duration_ms: None,
            pan_x: 0.0,
            pan_y: 0.0,
            zoom: 1.0,
            opacity: 1.0,
            speed: 1.0,
            muted: false,
            volume_db: 0.0,
            has_embedded_audio: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreflightSubtitleCue {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
    #[serde(default)]
    pub font_check: Option<PreflightFontCheck>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreflightTrack {
    pub id: String,
    pub name: String,
    pub kind: PreflightTrackKind,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub volume_db: f64,
    #[serde(default)]
    pub clips: Vec<PreflightClip>,
    #[serde(default)]
    pub subtitle_cues: Vec<PreflightSubtitleCue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreflightProject {
    pub id: String,
    pub name: String,
    pub canvas_width: u32,
    pub canvas_height: u32,
    #[serde(default)]
    pub media_pool: Vec<PreflightMediaAsset>,
    #[serde(default)]
    pub layers: Vec<PreflightLayer>,
    #[serde(default)]
    pub tracks: Vec<PreflightTrack>,
}

fn has_invalid_path_chars(raw_path: &str) -> bool {
    raw_path
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

/// Pure pre-export preflight inspection over a project snapshot and an injected
/// asset-existence predicate (zero filesystem I/O in domain).
pub fn run_preflight<F>(project: &PreflightProject, mut asset_exists: F) -> PreflightReport
where
    F: FnMut(&str) -> bool,
{
    let mut issues = Vec::new();
    let mut emitted_keys: HashSet<(PreflightIssueCode, String)> = HashSet::new();

    let mut source_durations: HashMap<&str, u32> = HashMap::new();
    for asset in &project.media_pool {
        if has_invalid_path_chars(&asset.path) {
            continue;
        }
        if let Some(dur) = asset.duration_ms {
            let trimmed = asset.path.trim();
            if !trimmed.is_empty() {
                source_durations
                    .entry(trimmed)
                    .and_modify(|existing| *existing = (*existing).min(dur))
                    .or_insert(dur);
            }
        }
    }

    check_missing_assets(project, &mut asset_exists, &mut emitted_keys, &mut issues);
    check_clip_ranges_and_visibility(project, &source_durations, &mut emitted_keys, &mut issues);
    check_subtitle_tracks(project, &mut emitted_keys, &mut issues);
    check_text_and_subtitle_fonts(project, &mut emitted_keys, &mut issues);
    check_audible_audio(project, &mut emitted_keys, &mut issues);

    PreflightReport::from_issues(issues)
}

fn push_unique_issue(
    issues: &mut Vec<PreflightIssue>,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issue: PreflightIssue,
) {
    if emitted.insert((issue.code, issue.target_id.clone())) {
        issues.push(issue);
    }
}

fn check_missing_assets<F>(
    project: &PreflightProject,
    asset_exists: &mut F,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issues: &mut Vec<PreflightIssue>,
) where
    F: FnMut(&str) -> bool,
{
    for asset in &project.media_pool {
        let invalid_chars = has_invalid_path_chars(&asset.path);
        let trimmed = asset.path.trim();
        if invalid_chars || trimmed.is_empty() || !asset_exists(trimmed) {
            let message_ja = if invalid_chars {
                format!(
                    "メディアプール素材 '{}' ({}) のファイルパスに使用できない制御文字・行区切り文字・BOM が含まれています。",
                    asset.name, asset.id
                )
            } else {
                format!(
                    "メディアプール素材 '{}' ({}) のファイルが見つかりません: '{}'",
                    asset.name, asset.id, asset.path
                )
            };
            push_unique_issue(
                issues,
                emitted,
                PreflightIssue {
                    severity: PreflightSeverity::Error,
                    code: PreflightIssueCode::MissingAsset,
                    target_id: asset.id.clone(),
                    message_ja,
                    suggestion_ja:
                        "素材ファイルのパスを実在するファイルへ差し替えるか、不要であればメディアプールから削除してください。"
                            .to_string(),
                    font_resolution: None,
                },
            );
        }
    }

    for layer in &project.layers {
        let Some(ref path) = layer.source_path else {
            continue;
        };
        let invalid_chars = has_invalid_path_chars(path);
        let trimmed = path.trim();
        if invalid_chars || trimmed.is_empty() || !asset_exists(trimmed) {
            let message_ja = if invalid_chars {
                format!(
                    "レイヤー '{}' ({}) が参照する画像パスに使用できない制御文字・行区切り文字・BOM が含まれています。",
                    layer.name, layer.id
                )
            } else {
                format!(
                    "レイヤー '{}' ({}) が参照する画像ファイルが見つかりません: '{}'",
                    layer.name, layer.id, path
                )
            };
            push_unique_issue(
                issues,
                emitted,
                PreflightIssue {
                    severity: PreflightSeverity::Error,
                    code: PreflightIssueCode::MissingAsset,
                    target_id: layer.id.clone(),
                    message_ja,
                    suggestion_ja:
                        "レイヤーの参照先ファイルパスを実在する画像へ更新するか、レイヤーを削除してください。"
                            .to_string(),
                    font_resolution: None,
                },
            );
        }
    }

    for track in &project.tracks {
        for clip in &track.clips {
            let invalid_chars = has_invalid_path_chars(&clip.source_path);
            let trimmed = clip.source_path.trim();
            if invalid_chars || trimmed.is_empty() || !asset_exists(trimmed) {
                let message_ja = if invalid_chars {
                    format!(
                        "トラック '{}' のクリップ '{}' ({}) が参照する素材パスに使用できない制御文字・行区切り文字・BOM が含まれています。",
                        track.id, clip.name, clip.id
                    )
                } else {
                    format!(
                        "トラック '{}' のクリップ '{}' ({}) が参照する素材ファイルが見つかりません: '{}'",
                        track.id, clip.name, clip.id, clip.source_path
                    )
                };
                push_unique_issue(
                    issues,
                    emitted,
                    PreflightIssue {
                        severity: PreflightSeverity::Error,
                        code: PreflightIssueCode::MissingAsset,
                        target_id: clip.id.clone(),
                        message_ja,
                        suggestion_ja:
                            "欠損した素材ファイルを元の場所へ戻すか、クリップの参照先を実在する素材へ差し替えてください。"
                                .to_string(),
                        font_resolution: None,
                    },
                );
            }
        }
    }
}

fn check_clip_ranges_and_visibility(
    project: &PreflightProject,
    source_durations: &HashMap<&str, u32>,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issues: &mut Vec<PreflightIssue>,
) {
    for track in &project.tracks {
        for clip in &track.clips {
            let speed_invalid = !clip.speed.is_finite() || clip.speed <= 0.0;
            if clip.duration_ms == 0
                || clip.start_ms.checked_add(clip.duration_ms).is_none()
                || speed_invalid
            {
                push_unique_issue(
                    issues,
                    emitted,
                    PreflightIssue {
                        severity: PreflightSeverity::Error,
                        code: PreflightIssueCode::InvalidTimeRange,
                        target_id: clip.id.clone(),
                        message_ja: format!(
                            "クリップ '{}' ({}) の時間範囲または再生速度が不正です（start_ms={}, duration_ms={}, speed={}）。",
                            clip.name, clip.id, clip.start_ms, clip.duration_ms, clip.speed
                        ),
                        suggestion_ja:
                            "duration_ms を 1ms 以上にし、開始時刻＋尺が上限を超えない正の再生速度へ修正してください。"
                                .to_string(),
                        font_resolution: None,
                    },
                );
            } else if let Some(source_duration_ms) = clip.source_duration_ms.or_else(|| {
                if has_invalid_path_chars(&clip.source_path) {
                    return None;
                }
                let trimmed = clip.source_path.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    source_durations.get(trimmed).copied()
                }
            }) {
                let consumed_source_ms =
                    (f64::from(clip.duration_ms) * clip.speed).ceil().max(0.0) as u64;
                let required_end_ms =
                    u64::from(clip.source_in_ms).saturating_add(consumed_source_ms);
                if required_end_ms > u64::from(source_duration_ms) {
                    let available_ms =
                        u64::from(source_duration_ms).saturating_sub(u64::from(clip.source_in_ms));
                    let max_duration_ms = max_safe_clip_duration_ms(available_ms, clip.speed);
                    let suggestion_ja = if available_ms == 0 {
                        format!(
                            "source_in_ms（現在 {}ms）を元素材の長さ（{}ms）未満へ下げてください。",
                            clip.source_in_ms, source_duration_ms
                        )
                    } else if max_duration_ms == 0 {
                        if clip.source_in_ms > 0 {
                            format!(
                                "再生速度（speed={}）を下げるか、source_in_ms を下げてください。",
                                clip.speed
                            )
                        } else {
                            format!("再生速度（speed={}）を下げてください。", clip.speed)
                        }
                    } else {
                        format!(
                            "source_in_ms を下げるか、duration_ms を {}ms 以下へ短縮してください。",
                            max_duration_ms
                        )
                    };
                    push_unique_issue(
                        issues,
                        emitted,
                        PreflightIssue {
                            severity: PreflightSeverity::Error,
                            code: PreflightIssueCode::TrimExceedsSource,
                            target_id: clip.id.clone(),
                            message_ja: format!(
                                "クリップ '{}' ({}) の切り出し終端（{}ms）が元素材の長さ（{}ms）を超えています（source_in_ms={}, duration_ms={}, speed={}）。",
                                clip.name,
                                clip.id,
                                required_end_ms,
                                source_duration_ms,
                                clip.source_in_ms,
                                clip.duration_ms,
                                clip.speed
                            ),
                            suggestion_ja,
                            font_resolution: None,
                        },
                    );
                }
            }

            if track.kind == PreflightTrackKind::Video {
                check_video_clip_visibility(track, clip, emitted, issues);
            }
        }
    }
}

fn check_video_clip_visibility(
    track: &PreflightTrack,
    clip: &PreflightClip,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issues: &mut Vec<PreflightIssue>,
) {
    if !track.visible {
        push_unique_issue(
            issues,
            emitted,
            PreflightIssue {
                severity: PreflightSeverity::Warning,
                code: PreflightIssueCode::InvisibleClip,
                target_id: clip.id.clone(),
                message_ja: format!(
                    "映像クリップ '{}' ({}) は非表示のトラック '{}' に配置されているため画面に映りません。",
                    clip.name, clip.id, track.id
                ),
                suggestion_ja: format!(
                    "トラック '{}' の visible を true に戻すか、不要なクリップを削除してください。",
                    track.id
                ),
                font_resolution: None,
            },
        );
        return;
    }

    if !clip.opacity.is_finite() || clip.opacity <= MIN_VISIBLE_OPACITY {
        let message_ja = if !clip.opacity.is_finite() {
            format!(
                "映像クリップ '{}' ({}) の不透明度が非有限値（opacity={}）のため書き出し映像に正しく表示されません。",
                clip.name, clip.id, clip.opacity
            )
        } else {
            format!(
                "映像クリップ '{}' ({}) の不透明度が 0 に近いため（opacity={}）書き出し映像に表示されません。",
                clip.name, clip.id, clip.opacity
            )
        };
        push_unique_issue(
            issues,
            emitted,
            PreflightIssue {
                severity: PreflightSeverity::Warning,
                code: PreflightIssueCode::InvisibleClip,
                target_id: clip.id.clone(),
                message_ja,
                suggestion_ja:
                    "意図的な非表示でなければ opacity を 0.01〜1.0 の範囲（例: 1.0）へ引き上げてください。"
                        .to_string(),
                font_resolution: None,
            },
        );
        return;
    }

    if !clip.zoom.is_finite() || clip.zoom <= 0.0 {
        push_unique_issue(
            issues,
            emitted,
            PreflightIssue {
                severity: PreflightSeverity::Warning,
                code: PreflightIssueCode::InvisibleClip,
                target_id: clip.id.clone(),
                message_ja: format!(
                    "映像クリップ '{}' ({}) の拡大率が 0 以下のため（zoom={}）画面に表示されません。",
                    clip.name, clip.id, clip.zoom
                ),
                suggestion_ja: "zoom を 0.1〜10.0（既定 1.0）の範囲へ設定してください。"
                    .to_string(),
                font_resolution: None,
            },
        );
        return;
    }

    let offscreen_limit = 0.5 * (1.0 + clip.zoom);
    let is_offscreen = !clip.pan_x.is_finite()
        || !clip.pan_y.is_finite()
        || clip.pan_x.abs() >= offscreen_limit
        || clip.pan_y.abs() >= offscreen_limit;
    if is_offscreen {
        push_unique_issue(
            issues,
            emitted,
            PreflightIssue {
                severity: PreflightSeverity::Warning,
                code: PreflightIssueCode::InvisibleClip,
                target_id: clip.id.clone(),
                message_ja: format!(
                    "映像クリップ '{}' ({}) が画面外へ完全にはみ出しています（pan_x={}, pan_y={}, zoom={}）。",
                    clip.name, clip.id, clip.pan_x, clip.pan_y, clip.zoom
                ),
                suggestion_ja:
                    "pan_x / pan_y を画面内（中央は 0.0, 0.0）へ戻すか、zoom を調整してください。"
                        .to_string(),
                font_resolution: None,
            },
        );
    }
}

fn check_subtitle_tracks(
    project: &PreflightProject,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issues: &mut Vec<PreflightIssue>,
) {
    for track in &project.tracks {
        if track.subtitle_cues.is_empty() {
            continue;
        }

        let mut valid_cues: Vec<&PreflightSubtitleCue> =
            Vec::with_capacity(track.subtitle_cues.len());
        for cue in &track.subtitle_cues {
            if cue.end_ms <= cue.start_ms {
                push_unique_issue(
                    issues,
                    emitted,
                    PreflightIssue {
                        severity: PreflightSeverity::Error,
                        code: PreflightIssueCode::InvalidTimeRange,
                        target_id: cue.id.clone(),
                        message_ja: format!(
                            "字幕キュー '{}' の終了時刻（{}ms）が開始時刻（{}ms）以下になっています。",
                            cue.id, cue.end_ms, cue.start_ms
                        ),
                        suggestion_ja:
                            "end_ms を start_ms より大きい値へ修正してください。".to_string(),
                        font_resolution: None,
                    },
                );
            } else {
                valid_cues.push(cue);
            }
        }

        valid_cues.sort_by(|a, b| {
            a.start_ms
                .cmp(&b.start_ms)
                .then_with(|| a.end_ms.cmp(&b.end_ms))
                .then_with(|| a.id.cmp(&b.id))
        });

        let mut active: Option<&PreflightSubtitleCue> = None;
        for cue in valid_cues {
            if let Some(prev) = active {
                if prev.end_ms > cue.start_ms {
                    push_unique_issue(
                        issues,
                        emitted,
                        PreflightIssue {
                            severity: PreflightSeverity::Warning,
                            code: PreflightIssueCode::OverlappingSubtitles,
                            target_id: cue.id.clone(),
                            message_ja: format!(
                                "トラック '{}' 内で字幕 '{}'（{}〜{}ms）と '{}'（{}〜{}ms）の表示時間帯が重なっています。",
                                track.id,
                                prev.id,
                                prev.start_ms,
                                prev.end_ms,
                                cue.id,
                                cue.start_ms,
                                cue.end_ms
                            ),
                            suggestion_ja: format!(
                                "字幕 '{}' の開始時刻を {}ms 以降へずらすか、'{}' の終了時刻を短縮してください。",
                                cue.id, prev.end_ms, prev.id
                            ),
                            font_resolution: None,
                        },
                    );
                }
                if cue.end_ms > prev.end_ms {
                    active = Some(cue);
                }
            } else {
                active = Some(cue);
            }
        }
    }
}

fn max_safe_clip_duration_ms(available_source_ms: u64, speed: f64) -> u64 {
    if available_source_ms == 0 || !speed.is_finite() || speed <= 0.0 {
        return 0;
    }
    let raw = (available_source_ms as f64 / speed).floor();
    if !raw.is_finite() || raw <= 0.0 {
        return 0;
    }
    let mut candidate = raw.min(f64::from(u32::MAX)) as u64;
    // Step down if IEEE-754 rounding makes ceil(candidate * speed) exceed available_source_ms.
    while candidate > 0 && ((candidate as f64) * speed).ceil().max(0.0) as u64 > available_source_ms
    {
        candidate -= 1;
    }
    candidate
}

fn is_clip_time_and_speed_valid(clip: &PreflightClip) -> bool {
    clip.duration_ms > 0
        && clip.start_ms.checked_add(clip.duration_ms).is_some()
        && clip.speed.is_finite()
        && clip.speed > 0.0
}

fn check_audible_audio(
    project: &PreflightProject,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issues: &mut Vec<PreflightIssue>,
) {
    // Pure photo-only canvas with no timeline tracks does not expect audio.
    if project.tracks.is_empty() && !project.layers.is_empty() {
        return;
    }

    let any_solo = project.tracks.iter().any(|track| {
        (track.kind.is_audio() || track.kind == PreflightTrackKind::Video) && track.solo
    });

    let mut total_audio_clips = 0usize;
    let mut invalid_audio_clips = 0usize;
    let mut has_audible_clip = false;

    for track in &project.tracks {
        if track.kind.is_audio() {
            total_audio_clips += track.clips.len();
            let track_audible = !track.muted && (!any_solo || track.solo);
            for clip in &track.clips {
                let valid = is_clip_time_and_speed_valid(clip);
                if !valid {
                    invalid_audio_clips += 1;
                    continue;
                }
                if !track_audible {
                    continue;
                }
                let gain_db = track.volume_db + clip.volume_db;
                if !clip.muted && gain_db.is_finite() && gain_db > MIN_AUDIBLE_GAIN_DB {
                    has_audible_clip = true;
                    break;
                }
            }
        } else if track.kind == PreflightTrackKind::Video {
            let track_audible = track.visible && !track.muted && (!any_solo || track.solo);
            for clip in &track.clips {
                if !clip.has_embedded_audio {
                    continue;
                }
                total_audio_clips += 1;
                let valid = is_clip_time_and_speed_valid(clip);
                if !valid {
                    invalid_audio_clips += 1;
                    continue;
                }
                if !track_audible {
                    continue;
                }
                let gain_db = track.volume_db + clip.volume_db;
                if !clip.muted && gain_db.is_finite() && gain_db > MIN_AUDIBLE_GAIN_DB {
                    has_audible_clip = true;
                    break;
                }
            }
        }

        if has_audible_clip {
            break;
        }
    }

    if !has_audible_clip {
        let (message_ja, suggestion_ja) = if total_audio_clips == 0 {
            (
                "タイムラインに再生可能な音声クリップが 1 件も配置されていないため、無音の動画になります。"
                    .to_string(),
                "BGM・ナレーション・効果音などの音声クリップを音声トラックへ追加するか、意図的な無音動画であればこのまま書き出してください。"
                    .to_string(),
            )
        } else if invalid_audio_clips == total_audio_clips {
            (
                "配置されている音声クリップの時間範囲または再生速度が不正なため、再生可能な音声がありません。"
                    .to_string(),
                "音声クリップおよび付属音声付き映像クリップの duration_ms（1ms 以上）・開始時刻＋尺・再生速度（正の有限値）を修正してください。"
                    .to_string(),
            )
        } else if invalid_audio_clips > 0 {
            (
                "すべての音声クリップが不正な時間範囲／再生速度、またはミュート／ソロ除外／非表示／極小音量の状態のため、無音の動画になります。"
                    .to_string(),
                "時間範囲・再生速度の修正とあわせ、音声トラック・映像トラックおよびクリップのミュート・ソロ・表示設定・音量（volume_db > -59.5 dB）を見直してください。"
                    .to_string(),
            )
        } else {
            (
                "すべての音声トラックまたは音声クリップがミュート／ソロ除外／非表示／極小音量の状態のため、無音の動画になります。"
                    .to_string(),
                "音声トラック・映像トラックおよびクリップのミュート・ソロ・表示設定を見直し、音量（volume_db）が -59.5 dB を上回るよう調整してください。"
                    .to_string(),
            )
        };

        push_unique_issue(
            issues,
            emitted,
            PreflightIssue {
                severity: PreflightSeverity::Warning,
                code: PreflightIssueCode::NoAudibleAudio,
                target_id: project.id.clone(),
                message_ja,
                suggestion_ja,
                font_resolution: None,
            },
        );
    }
}

fn format_preflight_missing_glyphs(missing_glyphs: &[char]) -> String {
    const MAX_DISPLAY: usize = 16;
    let mut seen = HashSet::with_capacity(missing_glyphs.len());
    let mut unique: Vec<char> = Vec::with_capacity(missing_glyphs.len());
    for &ch in missing_glyphs {
        if seen.insert(ch) {
            unique.push(ch);
        }
    }
    let shown: Vec<String> = unique
        .iter()
        .take(MAX_DISPLAY)
        .map(|&ch| {
            if ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}') {
                format!("U+{:04X}", u32::from(ch))
            } else {
                format!("{ch} (U+{:04X})", u32::from(ch))
            }
        })
        .collect();
    if unique.len() > MAX_DISPLAY {
        format!(
            "{} ほか {} 文字",
            shown.join(", "),
            unique.len() - MAX_DISPLAY
        )
    } else {
        shown.join(", ")
    }
}

fn check_text_and_subtitle_fonts(
    project: &PreflightProject,
    emitted: &mut HashSet<(PreflightIssueCode, String)>,
    issues: &mut Vec<PreflightIssue>,
) {
    for layer in &project.layers {
        if !layer.visible || !layer.opacity.is_finite() || layer.opacity <= MIN_VISIBLE_OPACITY {
            continue;
        }
        let Some(ref font_check) = layer.font_check else {
            continue;
        };
        if font_check.fell_back {
            let message_ja = if font_check.requested_family.trim().is_empty() {
                format!(
                    "テキストレイヤー '{}' ({}) は書体が未指定のため「{}」で代替描画されます。",
                    layer.name, layer.id, font_check.resolved_family
                )
            } else {
                format!(
                    "テキストレイヤー '{}' ({}) の指定書体「{}」が見つからないため「{}」で代替描画されます。",
                    layer.name,
                    layer.id,
                    font_check.requested_family,
                    font_check.resolved_family
                )
            };
            push_unique_issue(
                issues,
                emitted,
                PreflightIssue {
                    severity: PreflightSeverity::Warning,
                    code: PreflightIssueCode::FontFallback,
                    target_id: layer.id.clone(),
                    message_ja,
                    suggestion_ja: format!(
                        "書体名の綴りを確認するか、この端末に導入されている書体（例: 「{}」や「sans-serif」）へ変更してください。",
                        font_check.resolved_family
                    ),
                    font_resolution: Some(font_check.clone()),
                },
            );
        }
        if !font_check.missing_glyphs.is_empty() {
            let glyphs = format_preflight_missing_glyphs(&font_check.missing_glyphs);
            push_unique_issue(
                issues,
                emitted,
                PreflightIssue {
                    severity: PreflightSeverity::Warning,
                    code: PreflightIssueCode::MissingGlyphs,
                    target_id: layer.id.clone(),
                    message_ja: format!(
                        "テキストレイヤー '{}' ({}) に描画できない文字が含まれています: {}。そのまま書き出すと空の四角等で表示されます。",
                        layer.name, layer.id, glyphs
                    ),
                    suggestion_ja:
                        "該当文字を含む書体へ変更するか、描画可能な文字へ置き換えてください。"
                            .to_string(),
                    font_resolution: Some(font_check.clone()),
                },
            );
        }
    }

    for track in &project.tracks {
        if track.kind != PreflightTrackKind::Subtitle || !track.visible {
            continue;
        }
        for cue in &track.subtitle_cues {
            let Some(ref font_check) = cue.font_check else {
                continue;
            };
            if font_check.fell_back {
                let message_ja = if font_check.requested_family.trim().is_empty() {
                    format!(
                        "トラック '{}' の字幕 '{}' は書体が未指定のため「{}」で代替描画されます。",
                        track.id, cue.id, font_check.resolved_family
                    )
                } else {
                    format!(
                        "トラック '{}' の字幕 '{}' の指定書体「{}」が見つからないため「{}」で代替描画されます。",
                        track.id,
                        cue.id,
                        font_check.requested_family,
                        font_check.resolved_family
                    )
                };
                push_unique_issue(
                    issues,
                    emitted,
                    PreflightIssue {
                        severity: PreflightSeverity::Warning,
                        code: PreflightIssueCode::FontFallback,
                        target_id: cue.id.clone(),
                        message_ja,
                        suggestion_ja: format!(
                            "字幕スタイルの書体名を確認するか、この端末に導入されている書体（例: 「{}」や「Sans」）へ変更してください。",
                            font_check.resolved_family
                        ),
                        font_resolution: Some(font_check.clone()),
                    },
                );
            }
            if !font_check.missing_glyphs.is_empty() {
                let glyphs = format_preflight_missing_glyphs(&font_check.missing_glyphs);
                push_unique_issue(
                    issues,
                    emitted,
                    PreflightIssue {
                        severity: PreflightSeverity::Warning,
                        code: PreflightIssueCode::MissingGlyphs,
                        target_id: cue.id.clone(),
                        message_ja: format!(
                            "トラック '{}' の字幕 '{}' に描画できない文字が含まれています: {}。そのまま書き出すと空の四角等で表示されます。",
                            track.id, cue.id, glyphs
                        ),
                        suggestion_ja:
                            "該当文字を含む書体へ変更するか、字幕テキスト内の文字を置き換えてください。"
                                .to_string(),
                        font_resolution: Some(font_check.clone()),
                    },
                );
            }
        }
    }
}
