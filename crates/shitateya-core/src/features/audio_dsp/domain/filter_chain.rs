use serde::{Deserialize, Serialize};

use super::{
    db_to_linear, AudioDspChain, AudioDspError, AutomationCurve, AutomationPoint, CompressorConfig,
    DelayConfig, EqBand, EqBandType, LimiterConfig, NoiseGateConfig, NoiseReductionConfig,
    PitchTimeConfig, ReverbConfig,
};

/// Verified, deterministic FFmpeg audio filter plan compiled from an `AudioDspChain`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioFilterPlan {
    pub filters: Vec<String>,
    pub filter_chain: Option<String>,
    pub active_stage_count: usize,
}

/// Compiles a validated `AudioDspChain` into a pure FFmpeg `-af` audio filter chain.
///
/// Signal routing follows standard studio console / Fairlight channel-strip order:
/// 1. Input Noise Gate (`agate`)
/// 2. FFT Noise Reduction (`afftdn`)
/// 3. 6-Band Parametric EQ (`highpass` -> `lowshelf` -> `equalizer` x3 -> `highshelf`)
/// 4. Compressor (`acompressor`)
/// 5. Pitch Shift & Time Stretch (`asetrate` -> `aresample` -> `atempo` stages)
/// 6. Spatial Effects (Delay `aecho`, Reverb multi-tap `aecho`)
/// 7. Time-varying Volume Automation (`volume=eval=frame`) & Stereo Pan Automation (`pan` / `aeval`)
/// 8. Master Output Gain (`volume=...dB`)
/// 9. Brickwall Limiter (`alimiter` with auto-level disabled)
pub fn build_ffmpeg_audio_filter_chain(
    chain: &AudioDspChain,
) -> Result<AudioFilterPlan, AudioDspError> {
    chain.validate()?;

    if !chain.enabled {
        return Ok(AudioFilterPlan {
            filters: Vec::new(),
            filter_chain: None,
            active_stage_count: 0,
        });
    }

    let mut filters = Vec::new();
    let mut active_stage_count = 0usize;

    if let Some(gate_filter) = build_noise_gate_filter(&chain.dynamics.noise_gate) {
        filters.push(gate_filter);
        active_stage_count += 1;
    }

    if let Some(nr_filter) = build_noise_reduction_filter(&chain.noise_reduction) {
        filters.push(nr_filter);
        active_stage_count += 1;
    }

    if chain.eq.enabled {
        let mut eq_active = false;
        for band in &chain.eq.bands {
            if let Some(band_filter) = build_eq_band_filter(band) {
                filters.push(band_filter);
                eq_active = true;
            }
        }
        if eq_active {
            active_stage_count += 1;
        }
    }

    if let Some(comp_filter) = build_compressor_filter(&chain.dynamics.compressor) {
        filters.push(comp_filter);
        active_stage_count += 1;
    }

    let pitch_time_filters = build_pitch_time_filters(&chain.pitch_time, chain.sample_rate_hz);
    if !pitch_time_filters.is_empty() {
        filters.extend(pitch_time_filters);
        active_stage_count += 1;
    }

    if let Some(delay_filter) = build_delay_filter(&chain.spatial.delay) {
        filters.push(delay_filter);
        active_stage_count += 1;
    }

    if let Some(reverb_filter) = build_reverb_filter(&chain.spatial.reverb) {
        filters.push(reverb_filter);
        active_stage_count += 1;
    }

    if let Some(vol_auto_filter) = build_volume_automation_filter(&chain.volume_automation) {
        filters.push(vol_auto_filter);
        active_stage_count += 1;
    }

    let pan_auto_filters = build_pan_automation_filters(&chain.pan_automation);
    if !pan_auto_filters.is_empty() {
        filters.extend(pan_auto_filters);
        active_stage_count += 1;
    }

    if chain.output_gain_db.abs() > 1e-4 {
        filters.push(format!("volume={:.3}dB", chain.output_gain_db));
        active_stage_count += 1;
    }

    if let Some(limiter_filter) = build_limiter_filter(&chain.dynamics.limiter) {
        filters.push(limiter_filter);
        active_stage_count += 1;
    }

    let filter_chain = if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    };

    Ok(AudioFilterPlan {
        filters,
        filter_chain,
        active_stage_count,
    })
}

fn build_eq_band_filter(band: &EqBand) -> Option<String> {
    if !band.is_effective() {
        return None;
    }
    match band.band_type {
        EqBandType::HighPass => Some(format!(
            "highpass=f={:.2}:t=q:w={:.3}:p=2",
            band.frequency_hz, band.q
        )),
        EqBandType::LowShelf => Some(format!(
            "lowshelf=f={:.2}:t=q:w={:.3}:g={:.2}",
            band.frequency_hz, band.q, band.gain_db
        )),
        EqBandType::Peak => Some(format!(
            "equalizer=f={:.2}:t=q:w={:.3}:g={:.2}",
            band.frequency_hz, band.q, band.gain_db
        )),
        EqBandType::HighShelf => Some(format!(
            "highshelf=f={:.2}:t=q:w={:.3}:g={:.2}",
            band.frequency_hz, band.q, band.gain_db
        )),
    }
}

fn build_noise_gate_filter(gate: &NoiseGateConfig) -> Option<String> {
    if !gate.enabled {
        return None;
    }
    let threshold = db_to_linear(gate.threshold_db).clamp(0.0001, 1.0);
    let range = db_to_linear(gate.range_db).clamp(0.0, 1.0);
    Some(format!(
        "agate=threshold={threshold:.6}:ratio={:.3}:attack={:.2}:release={:.2}:range={range:.6}",
        gate.ratio, gate.attack_ms, gate.release_ms
    ))
}

fn build_noise_reduction_filter(nr: &NoiseReductionConfig) -> Option<String> {
    if !nr.enabled {
        return None;
    }
    let track = if nr.track_noise { 1 } else { 0 };
    Some(format!(
        "afftdn=nr={:.2}:nf={:.2}:tn={track}",
        nr.reduction_db, nr.noise_floor_db
    ))
}

fn build_compressor_filter(comp: &CompressorConfig) -> Option<String> {
    if !comp.enabled {
        return None;
    }
    let threshold = db_to_linear(comp.threshold_db).clamp(0.000976563, 1.0);
    let knee = db_to_linear(comp.knee_db).clamp(1.0, 8.0);
    let makeup = db_to_linear(comp.makeup_gain_db).clamp(1.0, 64.0);
    Some(format!(
        "acompressor=threshold={threshold:.6}:ratio={:.3}:attack={:.2}:release={:.2}:knee={knee:.4}:makeup={makeup:.4}:mix={:.3}",
        comp.ratio, comp.attack_ms, comp.release_ms, comp.mix
    ))
}

fn build_limiter_filter(limiter: &LimiterConfig) -> Option<String> {
    if !limiter.enabled {
        return None;
    }
    let limit = db_to_linear(limiter.ceiling_db).clamp(0.0625, 1.0);
    Some(format!(
        "alimiter=limit={limit:.6}:attack={:.2}:release={:.2}:level=disabled",
        limiter.attack_ms, limiter.release_ms
    ))
}

fn build_delay_filter(delay: &DelayConfig) -> Option<String> {
    if !delay.enabled || delay.wet_mix <= 1e-4 {
        return None;
    }
    let mut delays = Vec::new();
    let mut decays = Vec::new();
    let max_taps = if delay.feedback > 0.05 { 4 } else { 1 };
    let mut tap_decay = delay.wet_mix.clamp(0.02, 0.92);

    for tap in 1..=max_taps {
        let tap_ms = (delay.delay_ms * f64::from(tap)).min(8_000.0);
        if tap_decay < 0.015 {
            break;
        }
        delays.push(format!("{tap_ms:.1}"));
        decays.push(format!("{tap_decay:.3}"));
        tap_decay *= delay.feedback.clamp(0.0, 0.9);
    }

    if delays.is_empty() {
        return None;
    }

    let in_gain = 0.85_f64;
    let out_gain = (1.0 / (1.0 + delay.wet_mix * 0.45)).clamp(0.5, 0.95);
    Some(format!(
        "aecho={in_gain:.3}:{out_gain:.3}:{}:{}",
        delays.join("|"),
        decays.join("|")
    ))
}

fn build_reverb_filter(reverb: &ReverbConfig) -> Option<String> {
    if !reverb.enabled || reverb.wet_mix <= 1e-4 {
        return None;
    }
    // Six mutually prime-ish reflection tap ratios emulate diffuse early + late
    // room reflections without metallic comb resonance.
    const TAP_RATIOS: [f64; 6] = [0.09, 0.17, 0.29, 0.44, 0.67, 0.93];
    let room_span_ms = 60.0 + reverb.room_size * 220.0 + reverb.decay_sec * 160.0;
    let damping_factor = 1.0 - reverb.damping * 0.45;
    let decay_time_ms = (reverb.decay_sec * 1_000.0).max(100.0);

    let mut delays = Vec::with_capacity(TAP_RATIOS.len());
    let mut decays = Vec::with_capacity(TAP_RATIOS.len());

    for ratio in TAP_RATIOS {
        let delay_ms = (reverb.pre_delay_ms + room_span_ms * ratio).clamp(5.0, 4_000.0);
        // Exponential RT60-inspired attenuation across reflection taps
        let exp_decay = (-3.0 * delay_ms / decay_time_ms).exp();
        let tap_gain = (reverb.wet_mix * 0.72 * exp_decay * damping_factor).clamp(0.02, 0.85);
        delays.push(format!("{delay_ms:.1}"));
        decays.push(format!("{tap_gain:.3}"));
    }

    let in_gain = 0.80_f64;
    let out_gain = (1.0 / (1.0 + reverb.wet_mix * 0.55)).clamp(0.55, 0.95);
    Some(format!(
        "aecho={in_gain:.3}:{out_gain:.3}:{}:{}",
        delays.join("|"),
        decays.join("|")
    ))
}

fn build_pitch_time_filters(pt: &PitchTimeConfig, sample_rate_hz: u32) -> Vec<String> {
    if !pt.enabled {
        return Vec::new();
    }
    let pitch_active = pt.pitch_semitones.abs() > 1e-4;
    let tempo_active = (pt.time_stretch - 1.0).abs() > 1e-4;
    if !pitch_active && !tempo_active {
        return Vec::new();
    }

    let mut out = Vec::new();
    let pitch_factor = 2.0_f64.powf(pt.pitch_semitones / 12.0);
    let effective_pitch_factor = if pitch_active {
        let shifted_rate = (f64::from(sample_rate_hz) * pitch_factor)
            .round()
            .max(1_000.0);
        out.push(format!("asetrate={shifted_rate:.0}"));
        out.push(format!("aresample={sample_rate_hz}"));
        shifted_rate / f64::from(sample_rate_hz)
    } else {
        1.0
    };

    // Compensate actual duration change introduced by the rounded `asetrate` stage
    // and apply the requested `time_stretch`.
    let required_atempo = pt.time_stretch / effective_pitch_factor;
    if (required_atempo - 1.0).abs() > 1e-4 {
        append_atempo_stages(required_atempo, &mut out);
    }
    out
}

/// Decomposes any positive tempo factor into chained FFmpeg `atempo` filters strictly
/// within `[0.5, 2.0]` for universal compatibility across FFmpeg 4.x through 9.x.
fn append_atempo_stages(mut remaining: f64, out: &mut Vec<String>) {
    if !remaining.is_finite() || remaining <= 0.0 {
        return;
    }
    while remaining < 0.5 {
        out.push("atempo=0.500000".to_string());
        remaining /= 0.5;
    }
    while remaining > 2.0 {
        out.push("atempo=2.000000".to_string());
        remaining /= 2.0;
    }
    if (remaining - 1.0).abs() > 1e-4 {
        out.push(format!("atempo={remaining:.6}"));
    }
}

fn build_volume_automation_filter(curve: &AutomationCurve) -> Option<String> {
    if !curve.enabled || curve.points.is_empty() {
        return None;
    }
    if curve.points.len() == 1 {
        let gain_db = curve.points[0].value;
        if gain_db.abs() <= 1e-4 {
            return None;
        }
        return Some(format!("volume={gain_db:.3}dB"));
    }

    let linear_points: Vec<(f64, f64)> = curve
        .points
        .iter()
        .map(|pt| (pt.time_ms as f64 / 1_000.0, db_to_linear(pt.value)))
        .collect();
    let expr = build_piecewise_linear_expr(&linear_points);
    Some(format!("volume=volume='{expr}':eval=frame"))
}

fn build_pan_automation_filters(curve: &AutomationCurve) -> Vec<String> {
    if !curve.enabled || curve.points.is_empty() {
        return Vec::new();
    }

    if curve.points.len() == 1 {
        let pan = curve.points[0].value;
        if pan.abs() <= 1e-4 {
            return Vec::new();
        }
        let left_gain = (1.0 - pan).clamp(0.0, 1.0);
        let right_gain = (1.0 + pan).clamp(0.0, 1.0);
        return vec![
            "aformat=channel_layouts=stereo".to_string(),
            format!("pan=stereo|c0={left_gain:.5}*c0|c1={right_gain:.5}*c1"),
        ];
    }

    let pan_points: Vec<(f64, f64)> = curve
        .points
        .iter()
        .map(|pt: &AutomationPoint| (pt.time_ms as f64 / 1_000.0, pt.value))
        .collect();
    let pan_expr = build_piecewise_linear_expr(&pan_points);
    let left_expr = format!("val(0)*min(1,max(0,1-({pan_expr})))");
    let right_expr = format!("val(1)*min(1,max(0,1+({pan_expr})))");

    vec![
        "aformat=channel_layouts=stereo".to_string(),
        format!("aeval='{left_expr}|{right_expr}':c=stereo"),
    ]
}

/// Builds a clamped piecewise-linear FFmpeg expression over timestamp variable `t` (seconds)
/// using a balanced binary decision tree so nesting depth stays `O(log N)` even for 100+ keyframes.
fn build_piecewise_linear_expr(points: &[(f64, f64)]) -> String {
    debug_assert!(!points.is_empty());
    if points.len() == 1 {
        return format!("{:.6}", points[0].1);
    }

    let seg_expr = |idx: usize| -> String {
        let (t0, v0) = points[idx];
        let (t1, v1) = points[idx + 1];
        let dt = (t1 - t0).max(1e-6);
        let dv = v1 - v0;
        if dv.abs() <= 1e-9 {
            format!("{v0:.6}")
        } else {
            format!("({v0:.6}+({dv:.6})*(t-{t0:.4})/{dt:.4})")
        }
    };

    fn build_balanced_tree(
        points: &[(f64, f64)],
        lo: usize,
        hi: usize,
        seg_expr: &dyn Fn(usize) -> String,
    ) -> String {
        if lo == hi {
            return seg_expr(lo);
        }
        let mid = lo + (hi - lo) / 2;
        let split_t = points[mid + 1].0;
        let left = build_balanced_tree(points, lo, mid, seg_expr);
        let right = build_balanced_tree(points, mid + 1, hi, seg_expr);
        format!("if(lt(t,{split_t:.4}),{left},{right})")
    }

    let last = points[points.len() - 1];
    let body = build_balanced_tree(points, 0, points.len() - 2, &seg_expr);
    let mut expr = format!("if(lt(t,{:.4}),{body},{:.6})", last.0, last.1);

    let (t_first, v_first) = points[0];
    if t_first > 1e-6 {
        expr = format!("if(lt(t,{t_first:.4}),{v_first:.6},{expr})");
    }
    expr
}
