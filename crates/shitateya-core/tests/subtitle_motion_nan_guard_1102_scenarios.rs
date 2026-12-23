//! 利用者シナリオ: 字幕アニメーションの非有限値・ゼロ継続時間保護（Issue #1102）。
//!
//! 非 GUI の字幕アニメーションドメイン層に対し、開始時刻・継続時間・フェード時間・
//! 移動量／高さに `NaN` / `±Infinity` / `0` 以下の継続時間を与えても、
//! 確認再生の評価値・整数配置値・書き出し用の位置式とフェード指示がいずれも安全に
//! 中立値へ退避され、通常の有限設定では修正前と完全に一致することを検証する。

use shitateya_core::features::timeline::domain::{
    SubtitleMotion, SubtitleMotionPlan, SubtitleShift,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
}

fn contains_non_finite_token(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for needle in [b"nan".as_slice(), b"inf".as_slice()] {
        let mut start = 0;
        while let Some(pos) = lower[start..].find(std::str::from_utf8(needle).unwrap()) {
            let abs = start + pos;
            let before_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphabetic();
            let after_idx = abs + needle.len();
            let after_ok = after_idx >= bytes.len() || !bytes[after_idx].is_ascii_alphabetic();
            if before_ok && after_ok {
                return true;
            }
            start = abs + 1;
        }
    }
    false
}

#[test]
fn subtitle_motion_guards_non_finite_and_zero_duration_values() {
    let mut bad_cases: Vec<(&str, usize, usize)> = Vec::new();
    let bad_vals = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

    // 1. SubtitleMotionPlan::at
    let mut at_checked = 0usize;
    let mut at_failed = 0usize;

    for v in bad_vals {
        let plans = [
            SubtitleMotionPlan {
                start_sec: v,
                duration_sec: 1.0,
                fade_in_sec: 0.2,
                fade_out_sec: 0.2,
                shift: SubtitleShift::SlideUp {
                    distance_px: 24.0,
                    duration_sec: 0.5,
                },
            },
            SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: v,
                fade_in_sec: 0.2,
                fade_out_sec: 0.2,
                shift: SubtitleShift::Pop {
                    height_px: 18.0,
                    duration_sec: 0.5,
                },
            },
            SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: 1.0,
                fade_in_sec: v,
                fade_out_sec: v,
                shift: SubtitleShift::Still,
            },
            SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                shift: SubtitleShift::SlideUp {
                    distance_px: v,
                    duration_sec: 0.5,
                },
            },
            SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                shift: SubtitleShift::Pop {
                    height_px: v,
                    duration_sec: 0.5,
                },
            },
            SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                shift: SubtitleShift::SlideUp {
                    distance_px: 24.0,
                    duration_sec: v,
                },
            },
            SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                shift: SubtitleShift::Pop {
                    height_px: 18.0,
                    duration_sec: v,
                },
            },
        ];
        for (plan_idx, plan) in plans.iter().enumerate() {
            for t_ms in [0, 100, 500, 1_000] {
                at_checked += 1;
                let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| plan.at(t_ms)));
                let Ok(m) = res else {
                    at_failed += 1;
                    continue;
                };
                let bad_shift = plan_idx >= 3 && m.offset_y_px != 0.0;
                if !m.offset_y_px.is_finite()
                    || !m.opacity.is_finite()
                    || !(0.0..=1.0).contains(&m.opacity)
                    || bad_shift
                {
                    at_failed += 1;
                }
            }
        }
    }

    // Zero / negative shift durations
    for bad_dur in [0.0, -0.5] {
        for shift in [
            SubtitleShift::SlideUp {
                distance_px: 24.0,
                duration_sec: bad_dur,
            },
            SubtitleShift::Pop {
                height_px: 18.0,
                duration_sec: bad_dur,
            },
        ] {
            let plan = SubtitleMotionPlan {
                start_sec: 0.0,
                duration_sec: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                shift,
            };
            for t_ms in [0, 250] {
                at_checked += 1;
                let m = plan.at(t_ms);
                if !m.offset_y_px.is_finite() || m.offset_y_px != 0.0 {
                    at_failed += 1;
                }
            }
        }
    }
    bad_cases.push(("motion_at", at_checked, at_failed));

    // 2. SubtitleMotion::overlay_offset_y
    let mut overlay_checked = 0usize;
    let mut overlay_failed = 0usize;
    for v in bad_vals {
        overlay_checked += 1;
        let m = SubtitleMotion {
            offset_y_px: v,
            opacity: 1.0,
        };
        if m.overlay_offset_y() != 0 {
            overlay_failed += 1;
        }
    }
    bad_cases.push(("overlay_round", overlay_checked, overlay_failed));

    // 3. ffmpeg_offset_y_expr & ffmpeg_alpha_filters
    let mut expr_checked = 0usize;
    let mut expr_failed = 0usize;
    let bad_expr_plans = [
        SubtitleMotionPlan {
            start_sec: f64::NAN,
            duration_sec: 1.0,
            fade_in_sec: 0.2,
            fade_out_sec: 0.2,
            shift: SubtitleShift::SlideUp {
                distance_px: 24.0,
                duration_sec: 0.5,
            },
        },
        SubtitleMotionPlan {
            start_sec: 0.0,
            duration_sec: 1.0,
            fade_in_sec: f64::INFINITY,
            fade_out_sec: f64::NAN,
            shift: SubtitleShift::SlideUp {
                distance_px: f64::INFINITY,
                duration_sec: 0.5,
            },
        },
        SubtitleMotionPlan {
            start_sec: 0.0,
            duration_sec: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.2,
            shift: SubtitleShift::SlideUp {
                distance_px: 24.0,
                duration_sec: 0.0,
            },
        },
        SubtitleMotionPlan {
            start_sec: 0.0,
            duration_sec: f64::NAN,
            fade_in_sec: 0.0,
            fade_out_sec: 0.3,
            shift: SubtitleShift::Pop {
                height_px: 18.0,
                duration_sec: -0.2,
            },
        },
        SubtitleMotionPlan {
            start_sec: 0.0,
            duration_sec: 1.0,
            fade_in_sec: f64::NEG_INFINITY,
            fade_out_sec: f64::INFINITY,
            shift: SubtitleShift::Pop {
                height_px: f64::NAN,
                duration_sec: 0.5,
            },
        },
    ];
    for plan in &bad_expr_plans {
        expr_checked += 1;
        let y_expr = plan.ffmpeg_offset_y_expr();
        let alpha_filters = plan.ffmpeg_alpha_filters();
        let y_ok = y_expr == "0" && !contains_non_finite_token(&y_expr);
        let alpha_ok = alpha_filters.iter().all(|f| !contains_non_finite_token(f));
        if !y_ok || !alpha_ok {
            expr_failed += 1;
        }
    }
    bad_cases.push(("ffmpeg_expr", expr_checked, expr_failed));

    for (label, checked, failed) in &bad_cases {
        eprintln!("ISSUE_1102_METRICS {label}: {failed}/{checked}");
    }

    // 4. Normal finite baseline hash check
    let baseline_plans = [
        SubtitleMotionPlan {
            start_sec: 1.0,
            duration_sec: 2.0,
            fade_in_sec: 0.25,
            fade_out_sec: 0.3,
            shift: SubtitleShift::Still,
        },
        SubtitleMotionPlan {
            start_sec: 0.5,
            duration_sec: 1.5,
            fade_in_sec: 0.2,
            fade_out_sec: 0.0,
            shift: SubtitleShift::SlideUp {
                distance_px: 28.0,
                duration_sec: 0.4,
            },
        },
        SubtitleMotionPlan {
            start_sec: 2.0,
            duration_sec: 1.8,
            fade_in_sec: 0.15,
            fade_out_sec: 0.0,
            shift: SubtitleShift::Pop {
                height_px: 20.0,
                duration_sec: 0.35,
            },
        },
    ];
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for plan in &baseline_plans {
        fnv1a_update(&mut hash, plan.ffmpeg_offset_y_expr().as_bytes());
        for f in plan.ffmpeg_alpha_filters() {
            fnv1a_update(&mut hash, f.as_bytes());
        }
        for t_ms in [0, 500, 750, 1_200, 2_200, 3_500] {
            let m = plan.at(t_ms);
            fnv1a_update(&mut hash, &m.offset_y_px.to_bits().to_le_bytes());
            fnv1a_update(&mut hash, &m.opacity.to_bits().to_le_bytes());
            fnv1a_update(&mut hash, &m.overlay_offset_y().to_le_bytes());
        }
    }
    eprintln!("ISSUE_1102_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0x07d7_114b_b004_05ac,
        "normal finite baseline changed unexpectedly"
    );

    let total_failed: usize = bad_cases.iter().map(|(_, _, f)| *f).sum();
    assert_eq!(
        total_failed, 0,
        "non-finite subtitle motion failures detected: {bad_cases:?}"
    );
}
