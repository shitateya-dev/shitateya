use shitateya_core::features::timeline::domain::{tokenize_subtitle_for_karaoke, KaraokeMode};

fn boundaries(tokens: &[shitateya_core::features::timeline::domain::KaraokeToken]) -> Vec<u32> {
    let mut out: Vec<u32> = tokens.iter().map(|t| t.start_ms).collect();
    if let Some(last) = tokens.last() {
        out.push(last.end_ms);
    }
    out
}

#[test]
fn karaoke_tokens_split_time_by_weight_even_with_punctuation_and_small_weights() {
    // 1. Char mode with punctuation: weights 1, 0.5, 1, 0.5, 1 (total 4.0)
    let punct = tokenize_subtitle_for_karaoke("あ、い、う", KaraokeMode::Char, 0, 1_000, None);
    let punct_b = boundaries(&punct);
    let last_dur = punct.last().map(|t| t.end_ms - t.start_ms);
    println!("PUNCT boundaries={punct_b:?} last_dur_ms={last_dur:?}");

    // 2. Word mode with equal small custom weights
    let small = tokenize_subtitle_for_karaoke(
        "あ|い|う",
        KaraokeMode::Word,
        0,
        900,
        Some(&[0.2, 0.2, 0.2]),
    );
    let small_b = boundaries(&small);
    println!("SMALL boundaries={small_b:?}");

    // 3. Non-regression: ordinary text with default weights
    let plain = tokenize_subtitle_for_karaoke("あ|い|う|え", KaraokeMode::Word, 0, 1_000, None);
    let plain_b = boundaries(&plain);
    let heavy = tokenize_subtitle_for_karaoke(
        "あ|い|う",
        KaraokeMode::Word,
        100,
        1_000,
        Some(&[3.0, 1.0, 2.0]),
    );
    let heavy_b = boundaries(&heavy);
    println!("PLAIN boundaries={plain_b:?} HEAVY boundaries={heavy_b:?}");

    assert_eq!(punct_b, vec![0, 250, 375, 625, 750, 1_000]);
    assert_eq!(last_dur, Some(250));
    assert_eq!(small_b, vec![0, 300, 600, 900]);
    assert_eq!(plain_b, vec![0, 250, 500, 750, 1_000]);
    assert_eq!(heavy_b, vec![100, 550, 700, 1_000]);

    for tokens in [&punct, &small, &plain, &heavy] {
        assert!(tokens.windows(2).all(|w| w[0].end_ms == w[1].start_ms));
        assert!(tokens.iter().all(|t| t.end_ms > t.start_ms));
    }
}
