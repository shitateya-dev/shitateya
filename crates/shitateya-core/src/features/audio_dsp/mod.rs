//! Non-destructive Fairlight-grade audio DSP engine:
//! 6-band parametric EQ, dynamics (noise gate / compressor / brickwall limiter),
//! FFT noise reduction, spatial effects (reverb / delay), pitch shift & time
//! stretch, time-varying volume/pan automation curves, built-in studio presets,
//! frequency response modeling, and real FFmpeg audio processing + spectral analysis.

pub mod adapters;
pub mod application;
pub mod domain;
