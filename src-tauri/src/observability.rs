//! Tauri-layer wrapper around Shitateya's opt-in Grafana LGTMP observability engine.

use shitateya_core::shared::observability::{
    self, ClientTelemetryEvent, SERVICE_NAME_CLI, SERVICE_NAME_DESKTOP,
};

use crate::contracts::{AppError, ClientTelemetryEventInputDto};

#[inline]
pub fn is_enabled() -> bool {
    observability::is_enabled()
}

#[inline]
pub fn is_otel_enabled() -> bool {
    observability::is_otel_enabled()
}

pub fn init_gui() {
    observability::init_from_env(SERVICE_NAME_DESKTOP);
}

pub fn init_cli() {
    observability::init_from_env(SERVICE_NAME_CLI);
}

pub fn shutdown() {
    observability::shutdown();
}

pub fn record_ipc(command: &str, duration_ms: f64, ok: bool) {
    observability::record_ipc(command, duration_ms, ok);
}

pub fn record_client_telemetry_event(input: ClientTelemetryEventInputDto) -> Result<(), AppError> {
    if !observability::is_otel_enabled() {
        return Ok(());
    }
    let event = ClientTelemetryEvent {
        kind: input.kind,
        level: input.level,
        component: input.component,
        event: input.event,
        message: input.message,
        duration_ms: input.duration_ms,
    };
    observability::record_client_event(&event)
        .map_err(|msg| AppError::InvalidInput(msg.to_string()))
}
