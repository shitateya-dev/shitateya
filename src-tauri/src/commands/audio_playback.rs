use std::sync::Arc;

use shitateya_core::features::timeline::domain::AudioMixPreset;
use tauri::State;

use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AppError, AudioMixPresetDto, NativeAudioMeterDto, NativeAudioModeDto, NativeAudioSeekInput,
    NativeAudioStartTimelineInput, NativeAudioStatusDto, NativeAudioUpdateParamsInput,
    NativeLibraryAudioStartInput,
};
use crate::native_audio::{NativeAudioMode, NativeAudioStatus, StartTimelineAudioRequest};

fn from_mix_preset(dto: AudioMixPresetDto) -> AudioMixPreset {
    match dto {
        AudioMixPresetDto::FullMix => AudioMixPreset::FullMix,
        AudioMixPresetDto::MusicOnly => AudioMixPreset::MusicOnly,
        AudioMixPresetDto::VoiceOnly => AudioMixPreset::VoiceOnly,
    }
}

fn to_status_dto(status: NativeAudioStatus) -> NativeAudioStatusDto {
    NativeAudioStatusDto {
        device_available: status.device_available,
        device_error: status.device_error,
        mode: match status.mode {
            NativeAudioMode::Idle => NativeAudioModeDto::Idle,
            NativeAudioMode::Timeline => NativeAudioModeDto::Timeline,
            NativeAudioMode::Library => NativeAudioModeDto::Library,
        },
        is_playing: status.is_playing,
        position_ms: status.position_ms,
        duration_ms: status.duration_ms,
        rate: status.rate,
        muted: status.muted,
        volume: status.volume,
        generation: (status.generation & 0xFFFF_FFFF) as u32,
        underrun_count: status.underrun_count.min(u64::from(u32::MAX)) as u32,
        active_entry_id: status.active_entry_id,
        error: status.error,
        meter: NativeAudioMeterDto {
            rms_left: status.meter.rms_left,
            rms_right: status.meter.rms_right,
            peak_left: status.meter.peak_left,
            peak_right: status.meter.peak_right,
            rms_db_left: status.meter.rms_db_left,
            rms_db_right: status.meter.rms_db_right,
            peak_db_left: status.meter.peak_db_left,
            peak_db_right: status.meter.peak_db_right,
            clipping: status.meter.clipping,
            active: status.meter.active,
        },
    }
}

#[tauri::command]
#[specta::specta]
pub fn get_native_audio_status(state: State<'_, AppState>) -> NativeAudioStatusDto {
    to_status_dto(state.native_audio.status())
}

#[tauri::command]
#[specta::specta]
pub fn native_audio_start_timeline(
    state: State<'_, AppState>,
    input: NativeAudioStartTimelineInput,
) -> NativeAudioStatusDto {
    to_status_dto(
        state
            .native_audio
            .start_timeline(StartTimelineAudioRequest {
                project_id: input.project_id,
                revision: input.revision,
                mix_preset: input.mix_preset.map(from_mix_preset),
                start_ms: input.start_ms,
                duration_ms: input.duration_ms,
                rate: input.rate,
                volume: input.volume,
                muted: input.muted,
                loop_playback: input.loop_playback,
            }),
    )
}

#[tauri::command]
#[specta::specta]
pub fn native_audio_update_params(
    state: State<'_, AppState>,
    input: NativeAudioUpdateParamsInput,
) -> NativeAudioStatusDto {
    to_status_dto(state.native_audio.update_timeline_params(
        input.revision,
        input.mix_preset.map(from_mix_preset),
        input.rate,
        input.volume,
        input.muted,
        input.loop_playback,
    ))
}

#[tauri::command]
#[specta::specta]
pub fn native_audio_seek(
    state: State<'_, AppState>,
    input: NativeAudioSeekInput,
) -> NativeAudioStatusDto {
    to_status_dto(state.native_audio.seek(input.position_ms))
}

#[tauri::command]
#[specta::specta]
pub fn native_audio_pause(state: State<'_, AppState>) -> NativeAudioStatusDto {
    to_status_dto(state.native_audio.pause())
}

#[tauri::command]
#[specta::specta]
pub fn native_audio_stop(state: State<'_, AppState>) -> NativeAudioStatusDto {
    to_status_dto(state.native_audio.stop())
}

#[tauri::command]
#[specta::specta]
pub async fn native_audio_start_library_preview(
    state: State<'_, AppState>,
    input: NativeLibraryAudioStartInput,
) -> Result<NativeAudioStatusDto, AppError> {
    let engine = Arc::clone(&state.native_audio);
    run_blocking(move || {
        Ok(to_status_dto(engine.start_library_preview(
            input.entry_id,
            input.start_ms.unwrap_or(0),
        )))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn native_audio_seek_library_preview(
    state: State<'_, AppState>,
    input: NativeAudioSeekInput,
) -> NativeAudioStatusDto {
    to_status_dto(state.native_audio.seek(input.position_ms))
}
