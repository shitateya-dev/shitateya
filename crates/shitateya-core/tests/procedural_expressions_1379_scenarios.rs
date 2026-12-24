//! 利用者シナリオ検証テスト: プロシージャル・エクスプレッション数式評価器＆
//! 実音声 3 帯域エンベロープ・オンセット連動キーフレーム合成エンジン (Issue #1379)

use std::f64::consts::{E, PI};

use shitateya_core::features::timeline::domain::{
    analyze_audio_reactive_envelopes, compile_expression, evaluate_expression_sequence,
    validate_audio_budget, AudioReactiveFrame, AudioReactiveInput, EasingKind, ExpressionKeyframe,
    ExpressionSequenceSpec, MAX_AUDIO_SAMPLES, MAX_EXPRESSION_BYTES, MAX_EXPRESSION_DEPTH,
    MAX_EXPRESSION_FRAMES, MAX_EXPRESSION_KEYFRAMES, MAX_EXPRESSION_NODES, MAX_EXPRESSION_TOKENS,
};

const NEG_ZERO_BITS: u64 = (-0.0_f64).to_bits();

fn assert_clean_f64(value: f64, label: &str) {
    assert!(value.is_finite(), "{label}: expected finite, got {value}");
    assert_ne!(
        value.to_bits(),
        NEG_ZERO_BITS,
        "{label}: expected no -0.0 bit pattern"
    );
}

fn assert_all_clean(values: &[f64], label: &str) {
    for (idx, &v) in values.iter().enumerate() {
        assert_clean_f64(v, &format!("{label}[{idx}]"));
    }
}

fn assert_audio_all_clean(frames: &[AudioReactiveFrame], label: &str) {
    for (idx, f) in frames.iter().enumerate() {
        for (name, v) in [
            ("level", f.level),
            ("bass", f.bass),
            ("mid", f.mid),
            ("treble", f.treble),
            ("onset", f.onset),
        ] {
            assert_clean_f64(v, &format!("{label}[{idx}].{name}"));
            assert!(
                (0.0..=1.0).contains(&v),
                "{label}[{idx}].{name} out of [0, 1]: {v}"
            );
        }
    }
}

fn eval_seq(
    expression: &str,
    fps: f64,
    frame_count: usize,
    keyframes: &[ExpressionKeyframe],
    audio: Option<&[AudioReactiveFrame]>,
) -> shitateya_core::features::timeline::domain::ExpressionSequenceResult {
    let spec = ExpressionSequenceSpec {
        expression,
        fps,
        frame_count,
        duration_sec: None,
        keyframes,
        audio,
    };
    let result = evaluate_expression_sequence(&spec).expect("expression should succeed");
    assert_eq!(result.values.len(), frame_count);
    assert_all_clean(&result.values, expression);
    assert_clean_f64(result.min_value, "min_value");
    assert_clean_f64(result.max_value, "max_value");
    result
}

fn synth_tone_pulse(
    freq_hz: f64,
    sample_rate: u32,
    total_sec: f64,
    start_sec: f64,
    end_sec: f64,
    amp: f32,
) -> Vec<f32> {
    let n = (sample_rate as f64 * total_sec).round() as usize;
    let sr = sample_rate as f64;
    let start_idx = (start_sec * sr).round() as usize;
    let end_idx = (end_sec * sr).round() as usize;
    (0..n)
        .map(|i| {
            if i >= start_idx && i < end_idx {
                let t = (i - start_idx) as f64 / sr;
                (amp as f64 * (2.0 * PI * freq_hz * t).sin()) as f32
            } else {
                0.0
            }
        })
        .collect()
}

fn to_stereo(mono: &[f32], left_gain: f32, right_gain: f32) -> Vec<f32> {
    let mut out = Vec::with_capacity(mono.len() * 2);
    for &s in mono {
        out.push(s * left_gain);
        out.push(s * right_gain);
    }
    out
}

fn linear_kf(time_sec: f64, value: f64) -> ExpressionKeyframe {
    ExpressionKeyframe {
        time_sec,
        value,
        easing: EasingKind::Linear,
    }
}

#[test]
fn s1_sandbox_operators_short_circuit_math_and_error_rejection() {
    // 四則・剰余・単項・比較・論理短絡・三項右結合・数学関数
    let res = eval_seq("(2 + 3) * 4 - 10 % 4 + (-3)", 24.0, 1, &[], None);
    assert!((res.values[0] - 15.0).abs() < 1e-12);

    // && / || 短絡評価（未評価側のゼロ除算や平方根負数が発火しない）
    let res_and = eval_seq("0 && (1 / 0)", 24.0, 1, &[], None);
    assert_eq!(res_and.values[0], 0.0);
    let res_or = eval_seq("1 || sqrt(-1)", 24.0, 1, &[], None);
    assert_eq!(res_or.values[0], 1.0);

    // 三項短絡評価と右結合
    let res_tern_sc = eval_seq("frame != 0 ? 1 / frame : 0", 24.0, 3, &[], None);
    assert_eq!(res_tern_sc.values[0], 0.0);
    assert!((res_tern_sc.values[1] - 1.0).abs() < 1e-12);
    assert!((res_tern_sc.values[2] - 0.5).abs() < 1e-12);
    let res_tern_assoc = eval_seq("1 ? 0 ? 2 : 3 : 4", 24.0, 1, &[], None);
    assert_eq!(res_tern_assoc.values[0], 3.0);

    // 数学定数・自然対数 log=ln・各種関数
    let res_math = eval_seq(
        "abs(-2) + sqrt(9) + pow(2, 3) + log(e) + floor(1.9) + ceil(1.1) + round(1.6) + min(4, 2) + max(4, 2) + sin(pi / 2) + cos(0) + tan(0) + exp(0)",
        24.0,
        1,
        &[],
        None,
    );
    // 2 + 3 + 8 + 1 + 1 + 2 + 2 + 2 + 4 + 1 + 1 + 0 + 1 = 28
    assert!((res_math.values[0] - 28.0).abs() < 1e-12);

    // clamp / linear / ease
    let res_clamp = eval_seq("clamp(15, 0, 10) + clamp(-3, 0, 10)", 24.0, 1, &[], None);
    assert_eq!(res_clamp.values[0], 10.0);

    let res_lin = eval_seq("linear(time, 0, 1, 10, 30)", 4.0, 6, &[], None);
    assert!((res_lin.values[0] - 10.0).abs() < 1e-12);
    assert!((res_lin.values[2] - 20.0).abs() < 1e-12);
    assert!((res_lin.values[4] - 30.0).abs() < 1e-12);
    assert!((res_lin.values[5] - 30.0).abs() < 1e-12);

    // ease: Hermite 3u^2 - 2u^3 (u=0.25 -> 0.15625, u=0.5 -> 0.5)
    let res_ease = eval_seq("ease(time, 0, 1, 0, 1)", 4.0, 6, &[], None);
    assert!((res_ease.values[0] - 0.0).abs() < 1e-12);
    assert!((res_ease.values[1] - 0.15625).abs() < 1e-12);
    assert!((res_ease.values[2] - 0.5).abs() < 1e-12);
    assert!((res_ease.values[4] - 1.0).abs() < 1e-12);
    assert!((res_ease.values[5] - 1.0).abs() < 1e-12);

    // 拒否されるべき構文・数値溢れ・文字列リテラル・定義域・上限ケース
    let invalid_cases = [
        "",
        "   ",
        "1 +",
        "(1 + 2",
        "1 2",
        "unknownVar",
        "unknownFn(1)",
        "1e500",
        "1 / 0",
        "5 % 0",
        "sqrt(-1)",
        "log(0)",
        "log(-2)",
        "pow(-1, 0.5)",
        "pow(0, -1)",
        "exp(1000)",
        "1e308 / 1e-10",
        "clamp(1, 5, 2)",
        "linear(0.5, 1, 1, 0, 10)",
        "ease(0.5, 2, 1, 0, 10)",
        "\"cycle\" + 1",
        "1 ? \"cycle\" : \"pingpong\"",
        "sin(1, 2)",
        "sin()",
        "min(1)",
        "clamp(1, 2)",
        "posterizeTime(12); ",
        "posterizeTime(12); 1; 2",
        "posterizeTime(time); 1",
        "posterizeTime(12); posterizeTime(6)",
        "posterizeTime(12); 1 + posterizeTime(6)",
        "tan(pi / 2)",
    ];
    for expr in &invalid_cases {
        let spec = ExpressionSequenceSpec {
            expression: expr,
            fps: 24.0,
            frame_count: 4,
            duration_sec: None,
            keyframes: &[],
            audio: None,
        };
        assert!(
            evaluate_expression_sequence(&spec).is_err(),
            "expected error for expression: {expr:?}"
        );
    }

    // 比較演算子と単項 !
    let res_cmp = eval_seq(
        "(1 < 2) + (2 <= 2) + (3 > 2) + (3 >= 3) + (4 == 4) + (4 != 5) + (!0) + (!5)",
        24.0,
        1,
        &[],
        None,
    );
    assert_eq!(res_cmp.values[0], 7.0);

    // B1: 二項演算子連鎖・関数+二項ネストのパース時深さ検査 (32 OK / 33 ERR)
    let chain_32 = std::iter::repeat_n("1", MAX_EXPRESSION_DEPTH + 1)
        .collect::<Vec<_>>()
        .join("+");
    let compiled_32 = compile_expression(&chain_32).expect("depth 32 chain should compile");
    assert_eq!(compiled_32.max_depth(), MAX_EXPRESSION_DEPTH);
    let chain_33 = std::iter::repeat_n("1", MAX_EXPRESSION_DEPTH + 2)
        .collect::<Vec<_>>()
        .join("+");
    assert!(compile_expression(&chain_33).is_err());
    let sin_32_plus_bin = format!(
        "{}(1 + 2){}",
        "sin(".repeat(MAX_EXPRESSION_DEPTH),
        ")".repeat(MAX_EXPRESSION_DEPTH)
    );
    assert!(compile_expression(&sin_32_plus_bin).is_err());

    // 入れ子深さ上限 (32 OK / 33 ERR)
    let depth_ok = format!(
        "{}1{}",
        "(".repeat(MAX_EXPRESSION_DEPTH - 1),
        ")".repeat(MAX_EXPRESSION_DEPTH - 1)
    );
    assert!(compile_expression(&depth_ok).is_ok());
    let depth_err = format!(
        "{}1{}",
        "(".repeat(MAX_EXPRESSION_DEPTH + 1),
        ")".repeat(MAX_EXPRESSION_DEPTH + 1)
    );
    assert!(compile_expression(&depth_err).is_err());

    // バイト数上限 (4096 OK / 4097 ERR)
    let pad_ok = format!("{}1", " ".repeat(MAX_EXPRESSION_BYTES - 1));
    assert!(compile_expression(&pad_ok).is_ok());
    let pad_err = format!("{}1", " ".repeat(MAX_EXPRESSION_BYTES));
    assert!(compile_expression(&pad_err).is_err());

    // トークン数上限超過 (> 512)
    let too_many_tokens = std::iter::repeat_n("1", MAX_EXPRESSION_TOKENS / 2 + 2)
        .collect::<Vec<_>>()
        .join("+");
    assert!(compile_expression(&too_many_tokens).is_err());

    // AST ノード数上限超過 (> 256)
    let too_many_nodes = std::iter::repeat_n("1", MAX_EXPRESSION_NODES)
        .collect::<Vec<_>>()
        .join("+");
    assert!(compile_expression(&too_many_nodes).is_err());

    // log(e) == 1.0 を再確認
    let _ = E;
}

#[test]
fn s2_wiggle_bounds_amplitude_utilization_frequency_octaves_continuity_and_seed() {
    let amp = 10.0;
    let w1 = eval_seq("wiggle(3, 10, 1, 42)", 60.0, 240, &[], None);
    let w1_dup = eval_seq("wiggle(3, 10, 1, 42)", 60.0, 240, &[], None);
    let w_seed2 = eval_seq("wiggle(3, 10, 1, 99)", 60.0, 240, &[], None);
    let w_oct4 = eval_seq("wiggle(3, 10, 4, 42)", 60.0, 240, &[], None);
    let w_fast = eval_seq("wiggle(12, 10, 1, 42)", 60.0, 240, &[], None);

    // ビット完全決定論性
    for (&a, &b) in w1.values.iter().zip(w1_dup.values.iter()) {
        assert_eq!(a.to_bits(), b.to_bits());
    }

    // 振幅境界 |wiggle| <= amp と振幅利用下限・正負出現
    let mut has_pos = false;
    let mut has_neg = false;
    let mut max_abs = 0.0_f64;
    for &v in &w1.values {
        assert!(v.abs() <= amp + 1e-12, "wiggle exceeded amp: {v}");
        if v > 0.0 {
            has_pos = true;
        }
        if v < 0.0 {
            has_neg = true;
        }
        max_abs = max_abs.max(v.abs());
    }
    assert!(
        has_pos && has_neg,
        "wiggle must produce both positive and negative values"
    );
    assert!(max_abs >= 0.3 * amp, "wiggle max_abs too small: {max_abs}");

    // シード分離とオクターブ差
    let seed_diff: f64 = w1
        .values
        .iter()
        .zip(w_seed2.values.iter())
        .map(|(a, b)| (a - b).abs())
        .sum();
    assert!(
        seed_diff > 1.0,
        "different seeds must yield distinct trajectories"
    );

    let oct_diff: f64 = w1
        .values
        .iter()
        .zip(w_oct4.values.iter())
        .map(|(a, b)| (a - b).abs())
        .sum();
    assert!(
        oct_diff > 1.0,
        "octaves=1 and octaves=4 must differ meaningfully"
    );

    // 周波数差（高周波のほうが全変動量が大きい）
    let tv_slow: f64 = w1.values.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
    let tv_fast: f64 = w_fast.values.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
    assert!(
        tv_fast > tv_slow * 1.5,
        "higher frequency must have larger total variation: fast={tv_fast}, slow={tv_slow}"
    );

    // 格子境界 t = 0.9958 -> 1.0042 の連続性（freq = 1.0 -> 格子点 t = 1.0 を跨ぐ）
    let w_fine = eval_seq("wiggle(1, 10, 2, 7)", 240.0, 480, &[], None);
    let jump = (w_fine.values[241] - w_fine.values[239]).abs();
    assert!(
        jump < 0.05 * amp,
        "discontinuity across integer grid boundary: {jump}"
    );
    println!("S2 wiggle: max_abs={max_abs:.4}, tv_slow={tv_slow:.2}, tv_fast={tv_fast:.2}, grid_jump={jump:.6}");

    // ゼロ周波数・ゼロ振幅
    let w_zero_f = eval_seq("wiggle(0, 10, 2, 1)", 24.0, 20, &[], None);
    let w_zero_a = eval_seq("wiggle(3, 0, 2, 1)", 24.0, 20, &[], None);
    assert!(w_zero_f.values.iter().all(|&v| v == 0.0));
    assert!(w_zero_a.values.iter().all(|&v| v == 0.0));

    // value + wiggle ベース加算
    let kfs = [linear_kf(0.0, 100.0), linear_kf(1.0, 100.0)];
    let w_base = eval_seq("value + wiggle(4, 10, 3, 5)", 24.0, 24, &kfs, None);
    for &v in &w_base.values {
        assert!(
            (90.0..=110.0).contains(&v),
            "value + wiggle out of range: {v}"
        );
    }

    // 不正パラメータ・seed 範囲外拒否
    for bad in [
        "wiggle(-1, 5, 1, 0)",
        "wiggle(1, -5, 1, 0)",
        "wiggle(1, 5, 0, 0)",
        "wiggle(1, 5, 9, 0)",
        "wiggle(1, 5, 1.5, 0)",
        "wiggle(1, 5, 1, 1.5)",
        "wiggle(1, 5, 1, 9007199254740993)",
        "wiggle(1, 5, 1, -9007199254740993)",
        "wiggle(1, 5, 1, 9007199254740993.0)",
        "wiggle(1, 5, 1, 9.007199254740993e15)",
        "wiggle(1, 5, 1, --9007199254740993)",
        "wiggle(1, 5, 1, +-9007199254740993)",
        "wiggle(1, 5, 1, 9007199254740993 + 0)",
        "wiggle(1, 5, 1, 1 ? 9007199254740993 : 0)",
        "wiggle(1, 5, 1, 9007199254740992 + 1)",
        "wiggle(1, 5, 1, pow(2, 53) + 1)",
    ] {
        let spec = ExpressionSequenceSpec {
            expression: bad,
            fps: 24.0,
            frame_count: 4,
            duration_sec: None,
            keyframes: &[],
            audio: None,
        };
        assert!(
            evaluate_expression_sequence(&spec).is_err(),
            "expected error for {bad}"
        );
    }
    // 短絡未到達分岐の超過リテラルは安全にスキップ、境界ちょうど ±2^53 は受理
    assert_eq!(
        eval_seq(
            "wiggle(1, 5, 1, 0 ? 9007199254740993 : 42)",
            24.0,
            2,
            &[],
            None
        )
        .values
        .len(),
        2
    );
    assert_eq!(
        eval_seq("wiggle(1, 5, 1, 9007199254740992)", 24.0, 2, &[], None)
            .values
            .len(),
        2
    );
    assert_eq!(
        eval_seq("wiggle(1, 5, 1, -9007199254740992)", 24.0, 2, &[], None)
            .values
            .len(),
        2
    );
}

#[test]
fn s3_loop_out_four_modes_posterize_time_and_smooth() {
    // 0 件・1 件・同一時刻キー・未ソート安定化（重複時刻は後方優先）
    assert_eq!(
        eval_seq("loopOut(\"cycle\")", 4.0, 4, &[], None).values,
        vec![0.0; 4]
    );
    assert_eq!(
        eval_seq("loopOut(\"cycle\")", 4.0, 4, &[linear_kf(0.5, 7.0)], None).values,
        vec![7.0; 4]
    );
    assert_eq!(
        eval_seq(
            "loopOut(\"cycle\")",
            4.0,
            4,
            &[linear_kf(0.5, 3.0), linear_kf(0.5, 9.0)],
            None
        )
        .values,
        vec![9.0; 4]
    );

    // ベース区間 [0.5, 1.5] (span = 1.0), 値 [10.0, 20.0] (Linear)
    // fps = 4 -> frame 0..=14 => t = 0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0, 3.25, 3.5
    let kfs_unsorted = [linear_kf(1.5, 20.0), linear_kf(0.5, 10.0)];

    let cyc = eval_seq("loopOut(\"cycle\")", 4.0, 15, &kfs_unsorted, None);
    assert_eq!(cyc.values[0], 10.0); // t=0.0 < t0
    assert_eq!(cyc.values[2], 10.0); // t=0.5 == t0
    assert_eq!(cyc.values[4], 15.0); // t=1.0
    assert_eq!(cyc.values[6], 20.0); // t=1.5 == tN
    assert!((cyc.values[7] - 12.5).abs() < 1e-12); // t=1.75 -> rem=0.25 -> 12.5
    assert!((cyc.values[10] - 10.0).abs() < 1e-12); // t=2.5 == t0 + 2*span -> rem=0 -> 10.0

    let pp = eval_seq("loopOut(\"pingpong\")", 4.0, 15, &kfs_unsorted, None);
    assert_eq!(pp.values[6], 20.0); // t=1.5 == tN
    assert!((pp.values[7] - 17.5).abs() < 1e-12); // t=1.75 -> returning
    assert!((pp.values[10] - 10.0).abs() < 1e-12); // t=2.5 == t0 + 2*span -> 10.0
    assert!((pp.values[12] - 15.0).abs() < 1e-12); // t=3.0 -> rising again
    assert!((pp.values[14] - 20.0).abs() < 1e-12); // t=3.5 == t0 + 3*span -> 20.0

    let off = eval_seq("loopOut(\"offset\")", 4.0, 15, &kfs_unsorted, None);
    assert_eq!(off.values[6], 20.0); // t=1.5 == tN
    assert!((off.values[7] - 22.5).abs() < 1e-12); // t=1.75 -> cycle 1: 12.5 + 10
    assert!((off.values[10] - 30.0).abs() < 1e-12); // t=2.5 -> cycle 2: 10 + 20
    assert!((off.values[12] - 35.0).abs() < 1e-12); // t=3.0 -> cycle 2: 15 + 20

    let cont = eval_seq("loopOut(\"continue\")", 4.0, 15, &kfs_unsorted, None);
    assert_eq!(cont.values[6], 20.0); // t=1.5 == tN
    assert!((cont.values[7] - 22.5).abs() < 1e-12); // slope=10/s
    assert!((cont.values[10] - 30.0).abs() < 1e-12); // t=2.5 -> 20 + 10*1.0

    // イージング区間での loopOut("continue") は到達速度ゼロ付近（EaseInOut）を反映する
    let kfs_ease = [
        ExpressionKeyframe {
            time_sec: 0.0,
            value: 0.0,
            easing: EasingKind::EaseInOut,
        },
        ExpressionKeyframe {
            time_sec: 1.0,
            value: 10.0,
            easing: EasingKind::EaseInOut,
        },
    ];
    let cont_ease = eval_seq("loopOut(\"continue\")", 4.0, 9, &kfs_ease, None);
    assert!((cont_ease.values[4] - 10.0).abs() < 1e-12);
    assert!(
        (cont_ease.values[8] - 10.0).abs() < 0.05,
        "EaseInOut arrival slope should be ~0, got {}",
        cont_ease.values[8]
    );

    // posterizeTime: 24 fps -> 12 fps (2コマ打ち) と隣接ステップ変化
    let post2 = eval_seq("posterizeTime(12); frame", 24.0, 8, &[], None);
    assert_eq!(post2.posterize_fps, Some(12.0));
    assert_eq!(post2.values[0], post2.values[1]);
    assert_ne!(post2.values[0], post2.values[2]);
    assert_eq!(post2.values, vec![0.0, 0.0, 2.0, 2.0, 4.0, 4.0, 6.0, 6.0]);

    // 24 fps -> 8 fps (3コマ打ち)
    let post3 = eval_seq("posterizeTime(8); frame", 24.0, 9, &[], None);
    assert_eq!(
        post3.values,
        vec![0.0, 0.0, 0.0, 3.0, 3.0, 3.0, 6.0, 6.0, 6.0]
    );

    // 非整数比 24 fps -> 10 fps
    let post10 = eval_seq("posterizeTime(10); time", 24.0, 6, &[], None);
    assert!((post10.values[0] - 0.0).abs() < 1e-12);
    assert!((post10.values[1] - 0.0).abs() < 1e-12);
    assert!((post10.values[2] - 0.0).abs() < 1e-12); // t=2/24=0.0833 -> 0.0
    assert!((post10.values[3] - 0.1).abs() < 1e-12); // t=3/24=0.125 -> 0.1

    // 単独式 posterizeTime(12)
    let post_solo = eval_seq("posterizeTime(12)", 24.0, 4, &[], None);
    assert_eq!(post_solo.values[0], post_solo.values[1]);
    assert!((post_solo.values[2] - (1.0 / 12.0)).abs() < 1e-12);

    // posterizeTime で音声連動変数も保持フレームから参照される
    let dummy_audio: Vec<AudioReactiveFrame> = (0..6)
        .map(|i| AudioReactiveFrame {
            level: i as f64 * 0.1,
            bass: i as f64 * 0.1,
            mid: 0.0,
            treble: 0.0,
            onset: 0.0,
        })
        .collect();
    let post_audio = eval_seq(
        "posterizeTime(12); audioBass",
        24.0,
        6,
        &[],
        Some(&dummy_audio),
    );
    assert_eq!(post_audio.values, vec![0.0, 0.0, 0.2, 0.2, 0.4, 0.4]);

    // smooth: 段差上の厳密平均 0.6・ウィンドウ外一致・端点クランプ・定数保持
    let step_kfs = [
        ExpressionKeyframe {
            time_sec: 1.0,
            value: 0.0,
            easing: EasingKind::Hold,
        },
        linear_kf(1.0 + 1e-6, 1.0),
    ];
    // width=0.4, samples=5 -> 間隔 0.1。中心 t=1.05 -> サンプル時刻 [0.85, 0.95, 1.05, 1.15, 1.25]
    // うち 3 点が 1.0、2 点が 0.0 => 厳密平均 0.6
    let sm = eval_seq("smooth(0.4, 5)", 20.0, 40, &step_kfs, None);
    assert_eq!(sm.values[0], 0.0); // t=0.0 ウィンドウ外は元値一致
    assert!(
        (sm.values[21] - 0.6).abs() < 1e-12,
        "expected 0.6, got {}",
        sm.values[21]
    );
    assert_eq!(sm.values[39], 1.0); // t=1.95 ウィンドウ外は元値一致

    let const_kfs = [linear_kf(0.0, 5.0), linear_kf(2.0, 5.0)];
    let sm_const = eval_seq("smooth(0.5, 5)", 10.0, 20, &const_kfs, None);
    assert!(sm_const.values.iter().all(|&v| (v - 5.0).abs() < 1e-12));

    // B3: 複数区間＋重複時刻（EaseInOut）で後方値が補間と loopOut("continue") に反映されること
    let kfs_dup = [
        ExpressionKeyframe {
            time_sec: 0.0,
            value: 0.0,
            easing: EasingKind::EaseInOut,
        },
        ExpressionKeyframe {
            time_sec: 1.0,
            value: 10.0,
            easing: EasingKind::EaseInOut,
        },
        ExpressionKeyframe {
            time_sec: 1.0,
            value: 50.0,
            easing: EasingKind::EaseInOut,
        },
    ];
    let dup_val = eval_seq("value", 2.0, 3, &kfs_dup, None);
    assert!(
        (dup_val.values[1] - 25.0).abs() < 1e-12,
        "expected 25.0 at t=0.5, got {}",
        dup_val.values[1]
    );
    let dup_cont = eval_seq("loopOut(\"continue\")", 2.0, 5, &kfs_dup, None);
    assert!(
        (dup_cont.values[4] - 50.0).abs() < 0.05,
        "duplicate keyframe slope must not explode, got {}",
        dup_cont.values[4]
    );

    // 省略形 loopOut() == loopOut("cycle"), smooth(0.2)
    assert_eq!(
        eval_seq("loopOut()", 4.0, 15, &kfs_unsorted, None).values,
        cyc.values
    );
    let sm_default = eval_seq("smooth(0.2)", 20.0, 40, &step_kfs, None);
    assert_eq!(sm_default.values[0], 0.0);

    // 不正引数拒否
    for bad in [
        "loopOut(\"invalid\")",
        "posterizeTime(0)",
        "posterizeTime(-1)",
        "posterizeTime(1001)",
        "smooth(-1, 5)",
        "smooth(0.2, 0)",
        "smooth(0.2, 66)",
        "smooth(0.2, 2.5)",
    ] {
        let spec = ExpressionSequenceSpec {
            expression: bad,
            fps: 24.0,
            frame_count: 4,
            duration_sec: None,
            keyframes: &[],
            audio: None,
        };
        assert!(
            evaluate_expression_sequence(&spec).is_err(),
            "expected error for {bad}"
        );
    }
}

#[test]
fn s4_audio_three_band_separation_stereo_low_sr_onset_and_expression_link() {
    let sr = 48_000_u32;
    let fps = 30.0_f64;
    let total_sec = 1.0_f64;
    let frame_count = 30_usize;

    // 1. 無音 -> 全 5 指標が厳密に 0.0
    let silence = vec![0.0_f32; sr as usize];
    let env_sil = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &silence,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_audio_all_clean(&env_sil, "silence");
    assert!(env_sil.iter().all(|f| {
        f.level == 0.0 && f.bass == 0.0 && f.mid == 0.0 && f.treble == 0.0 && f.onset == 0.0
    }));

    // 2. 100 Hz 純音パルス（0.2s..0.7s -> frame 6..21）
    let bass_pcm = synth_tone_pulse(100.0, sr, total_sec, 0.2, 0.7, 0.8);
    let env_bass = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_audio_all_clean(&env_bass, "bass_100hz");
    let steady_bass = env_bass[15]; // t = 0.5s
    assert!(
        steady_bass.level >= 0.7,
        "bass level too low: {:?}",
        steady_bass
    );
    assert!(
        steady_bass.bass >= 0.7,
        "bass band too low: {:?}",
        steady_bass
    );
    assert!(
        steady_bass.bass > steady_bass.mid * 3.0,
        "100Hz bass should dominate mid: {:?}",
        steady_bass
    );
    assert!(
        steady_bass.bass > steady_bass.treble * 3.0,
        "100Hz bass should dominate treble: {:?}",
        steady_bass
    );

    // 3. 900 Hz 純音パルス（Mid 帯域）
    let mid_pcm = synth_tone_pulse(900.0, sr, total_sec, 0.2, 0.7, 0.8);
    let env_mid = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &mid_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_audio_all_clean(&env_mid, "mid_900hz");
    let steady_mid = env_mid[15];
    assert!(
        steady_mid.level >= 0.7,
        "mid level too low: {:?}",
        steady_mid
    );
    assert!(steady_mid.mid >= 0.7, "mid band too low: {:?}", steady_mid);
    assert!(
        steady_mid.mid > steady_mid.bass * 3.0 && steady_mid.mid > steady_mid.treble * 3.0,
        "900Hz mid should dominate bass/treble: {:?}",
        steady_mid
    );

    // 4. 4000 Hz 純音パルス（Treble 帯域）
    let treble_pcm = synth_tone_pulse(4000.0, sr, total_sec, 0.2, 0.7, 0.8);
    let env_treble = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &treble_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_audio_all_clean(&env_treble, "treble_4000hz");
    let steady_treble = env_treble[15];
    assert!(
        steady_treble.level >= 0.7,
        "treble level too low: {:?}",
        steady_treble
    );
    assert!(
        steady_treble.treble >= 0.7,
        "treble band too low: {:?}",
        steady_treble
    );
    assert!(
        steady_treble.treble > steady_treble.bass * 3.0
            && steady_treble.treble > steady_treble.mid * 3.0,
        "4000Hz treble should dominate bass/mid: {:?}",
        steady_treble
    );

    // 5. ステレオ: 右チャンネル単独で反応、逆相ステレオで完全打ち消し
    let right_only = to_stereo(&bass_pcm, 0.0, 1.0);
    let env_right = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &right_only,
        channels: 2,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert!(env_right[15].bass >= 0.7, "right-only stereo must respond");

    let anti_phase = to_stereo(&bass_pcm, 1.0, -1.0);
    let env_cancel = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &anti_phase,
        channels: 2,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert!(env_cancel.iter().all(|f| {
        f.level == 0.0 && f.bass == 0.0 && f.mid == 0.0 && f.treble == 0.0 && f.onset == 0.0
    }));

    // 6. 低サンプルレート 8_000 Hz（100 Hz / 3000 Hz）
    let sr_low = 8_000_u32;
    let low_bass = synth_tone_pulse(100.0, sr_low, total_sec, 0.2, 0.8, 0.8);
    let low_treble = synth_tone_pulse(3000.0, sr_low, total_sec, 0.2, 0.8, 0.8);
    let env_lb = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &low_bass,
        channels: 1,
        sample_rate: sr_low,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    let env_lt = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &low_treble,
        channels: 1,
        sample_rate: sr_low,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_audio_all_clean(&env_lb, "8k_bass");
    assert_audio_all_clean(&env_lt, "8k_treble");
    assert!(env_lb[15].bass > env_lb[15].treble * 3.0);
    assert!(env_lt[15].treble > env_lt[15].bass * 3.0);

    // 7. 音声長不足（ゼロ埋め減衰）と超過（切り詰め）
    let short_pcm = synth_tone_pulse(100.0, sr, 0.3, 0.0, 0.3, 0.8);
    let env_short = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &short_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count: 30,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_eq!(env_short.len(), 30);
    assert!(env_short[29].level < env_short[5].level * 0.2);

    // N3: 音声長がフレーム途中で終了する部分フレームの厳密ゼロ埋め（RMS 跳ね上がり防止）
    let partial_samples = 1_600 + 2;
    let partial_pcm = vec![0.8_f32; partial_samples];
    let env_partial = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &partial_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count: 4,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_audio_all_clean(&env_partial, "partial_frame");
    assert_eq!(
        env_partial[1].onset, 0.0,
        "partial trailing frame must not trigger spurious onset: {:?}",
        env_partial[1]
    );

    let long_pcm = synth_tone_pulse(100.0, sr, 2.0, 0.0, 2.0, 0.8);
    let env_long = analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &long_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count: 15,
        attack_ms: None,
        release_ms: None,
    })
    .unwrap();
    assert_eq!(env_long.len(), 15);

    // 8. ビートオンセット厳密検証（無音 0.0 / 立ち上がり >= 0.8 / 定常 < 0.15 / 立ち下がり 0.0）
    assert!(
        env_bass[0..5].iter().all(|f| f.onset == 0.0),
        "onset must be 0 during leading silence"
    );
    let onset_peak = env_bass[6].onset.max(env_bass[7].onset);
    assert!(
        onset_peak >= 0.8,
        "onset must peak at beat start, got {onset_peak}"
    );
    assert!(
        env_bass[15].onset < 0.15,
        "onset must decay during steady sustain, got {}",
        env_bass[15].onset
    );
    assert!(
        env_bass[22].onset == 0.0 && env_bass[25].onset == 0.0,
        "onset must be 0 during falling/decay edge: {:?}",
        &env_bass[21..26]
    );

    println!(
        "S4 100Hz: bass={:.4} mid={:.4} treble={:.4} onset_peak={:.4} | 900Hz: mid={:.4} | 4kHz: treble={:.4}",
        steady_bass.bass, steady_bass.mid, steady_bass.treble, onset_peak, steady_mid.mid, steady_treble.treble
    );
    // 9. 数式内の音声連動値への反映
    let linked = eval_seq(
        "1.0 + audioBass * 0.5 + audioOnset * 0.25",
        fps,
        frame_count,
        &[],
        Some(&env_bass),
    );
    assert!((linked.values[0] - 1.0).abs() < 1e-12);
    assert!(linked.values[6] > 1.2 && linked.values[15] > 1.35);

    // 10. 不正音声入力拒否
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 0,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 3,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 1,
        sample_rate: 7_999,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 1,
        sample_rate: 192_001,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &[0.0, f32::NAN, 0.0],
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count: 1,
        attack_ms: None,
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &[0.0, 0.1, 0.2],
        channels: 2,
        sample_rate: sr,
        fps,
        frame_count: 1,
        attack_ms: None,
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: Some(0.0),
        release_ms: None,
    })
    .is_err());
    assert!(analyze_audio_reactive_envelopes(&AudioReactiveInput {
        samples: &bass_pcm,
        channels: 1,
        sample_rate: sr,
        fps,
        frame_count,
        attack_ms: None,
        release_ms: Some(f64::INFINITY),
    })
    .is_err());
}

#[test]
fn s5_budget_checked_mul_neg_zero_exclusion_and_bitwise_determinism() {
    // 1. 事前予算検証と checked_mul オーバーフロー拒否（巨大メモリ確保なし）
    assert!(validate_audio_budget(1, 48_000, MAX_AUDIO_SAMPLES, 10, 24.0).is_ok());
    assert!(validate_audio_budget(1, 48_000, MAX_AUDIO_SAMPLES + 1, 10, 24.0).is_err());
    assert!(validate_audio_budget(2, 192_000, 100, usize::MAX, 24.0).is_err());
    assert!(validate_audio_budget(2, 192_000, 100, MAX_EXPRESSION_FRAMES + 1, 24.0).is_err());
    assert!(validate_audio_budget(2, 192_000, 100, 0, 24.0).is_err());

    let empty_frames_res = evaluate_expression_sequence(&ExpressionSequenceSpec {
        expression: "time",
        fps: 24.0,
        frame_count: 0,
        duration_sec: None,
        keyframes: &[],
        audio: None,
    });
    assert!(empty_frames_res.is_err());

    let max_kfs: Vec<ExpressionKeyframe> = (0..MAX_EXPRESSION_KEYFRAMES)
        .map(|i| linear_kf(i as f64 * 0.001, i as f64))
        .collect();
    assert!(evaluate_expression_sequence(&ExpressionSequenceSpec {
        expression: "value",
        fps: 24.0,
        frame_count: 2,
        duration_sec: None,
        keyframes: &max_kfs,
        audio: None,
    })
    .is_ok());
    let mut over_kfs = max_kfs;
    over_kfs.push(linear_kf(10.0, 1.0));
    assert!(evaluate_expression_sequence(&ExpressionSequenceSpec {
        expression: "value",
        fps: 24.0,
        frame_count: 2,
        duration_sec: None,
        keyframes: &over_kfs,
        audio: None,
    })
    .is_err());

    // MAX_EXPRESSION_FRAMES ちょうどは受理
    let max_frame_res = evaluate_expression_sequence(&ExpressionSequenceSpec {
        expression: "1.0",
        fps: 60.0,
        frame_count: MAX_EXPRESSION_FRAMES,
        duration_sec: None,
        keyframes: &[],
        audio: None,
    });
    assert!(max_frame_res.is_ok());

    // 2. -0.0 ビット排除（ceil(-0.5), round(-0.4), 0.0 / -1.0, (-0.0) % 1.0, -0.0, 0.0 * -1.0）
    for expr in [
        "-0.0",
        "0.0 * -1.0",
        "0.0 / -1.0",
        "(-0.0) % 1.0",
        "ceil(-0.5)",
        "round(-0.4)",
    ] {
        let r = eval_seq(expr, 24.0, 1, &[], None);
        assert_eq!(r.values[0], 0.0);
        assert_ne!(
            r.values[0].to_bits(),
            NEG_ZERO_BITS,
            "expression {expr} leaked -0.0"
        );
    }

    // 3. 完全ビット決定論性（音声 5 フィールド＋数式出力＋統計値）
    let sr = 48_000_u32;
    let pcm = synth_tone_pulse(120.0, sr, 1.0, 0.1, 0.6, 0.75);
    let audio_in = AudioReactiveInput {
        samples: &pcm,
        channels: 1,
        sample_rate: sr,
        fps: 24.0,
        frame_count: 24,
        attack_ms: Some(6.0),
        release_ms: Some(90.0),
    };
    let env_a = analyze_audio_reactive_envelopes(&audio_in).unwrap();
    let env_b = analyze_audio_reactive_envelopes(&audio_in).unwrap();
    assert_audio_all_clean(&env_a, "det_env");
    for (fa, fb) in env_a.iter().zip(env_b.iter()) {
        assert_eq!(fa.level.to_bits(), fb.level.to_bits());
        assert_eq!(fa.bass.to_bits(), fb.bass.to_bits());
        assert_eq!(fa.mid.to_bits(), fb.mid.to_bits());
        assert_eq!(fa.treble.to_bits(), fb.treble.to_bits());
        assert_eq!(fa.onset.to_bits(), fb.onset.to_bits());
    }

    let kfs = [linear_kf(0.0, 10.0), linear_kf(0.5, 25.0)];
    let expr = "loopOut(\"offset\") + wiggle(3, 4, 3, 123) + audioBass * 5 + audioOnset * 2";
    let res_a = eval_seq(expr, 24.0, 24, &kfs, Some(&env_a));
    let res_b = eval_seq(expr, 24.0, 24, &kfs, Some(&env_b));
    assert_eq!(res_a.min_value.to_bits(), res_b.min_value.to_bits());
    assert_eq!(res_a.max_value.to_bits(), res_b.max_value.to_bits());
    for (&va, &vb) in res_a.values.iter().zip(res_b.values.iter()) {
        assert_eq!(va.to_bits(), vb.to_bits());
    }
}
