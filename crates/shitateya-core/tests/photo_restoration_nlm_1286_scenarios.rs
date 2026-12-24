use shitateya_core::features::render::domain::{
    denoise_image_nlm, enhance_photo_detail, restore_photo_rgba, NlmDenoiseConfig,
    PhotoDetailConfig, PhotoRestorationConfig, PhotoRestorationStats, RenderError,
    MAX_PHOTO_RESTORATION_PIXELS,
};

const KR: f64 = 0.2126;
const KG: f64 = 0.7152;
const KB: f64 = 0.0722;
const CB_SCALE: f64 = 2.0 * (1.0 - KB);
const CR_SCALE: f64 = 2.0 * (1.0 - KR);

/// Deterministic xorshift64 PRNG (zero external crates, zero transcendentals).
struct XorShift64(u64);

impl XorShift64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1_u64 << 53) as f64)
    }

    /// Irwin-Hall approximate standard normal N(0, 1) using sum of 12 uniforms.
    fn next_gauss(&mut self) -> f64 {
        let mut s = 0.0;
        for _ in 0..12 {
            s += self.next_unit();
        }
        s - 6.0
    }
}

fn rgb_to_ycbcr(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let y = KR * r + KG * g + KB * b;
    let cb = (b - y) / CB_SCALE;
    let cr = (r - y) / CR_SCALE;
    (y, cb, cr)
}

fn ycbcr_to_rgb(y: f64, cb: f64, cr: f64) -> (f64, f64, f64) {
    let r = y + CR_SCALE * cr;
    let b = y + CB_SCALE * cb;
    let g = (y - KR * r - KB * b) / KG;
    (r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0))
}

fn psnr_db_f64(mse: f64) -> f64 {
    if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (1.0 / mse).log10()
    }
}

fn ycbcr_psnr_and_mae(
    reference: &[u8],
    candidate: &[u8],
    width: usize,
    height: usize,
) -> (f64, f64, f64, f64) {
    let n = width * height;
    let mut mse_y = 0.0;
    let mut mse_c = 0.0;
    let mut mse_rgb = 0.0;
    let mut mae_c = 0.0;
    for i in 0..n {
        let b = i * 4;
        let rr = f64::from(reference[b]) / 255.0;
        let rg = f64::from(reference[b + 1]) / 255.0;
        let rb = f64::from(reference[b + 2]) / 255.0;
        let cr = f64::from(candidate[b]) / 255.0;
        let cg = f64::from(candidate[b + 1]) / 255.0;
        let cb = f64::from(candidate[b + 2]) / 255.0;

        mse_rgb += ((rr - cr).powi(2) + (rg - cg).powi(2) + (rb - cb).powi(2)) / 3.0;
        let (ry, rcb, rcr) = rgb_to_ycbcr(rr, rg, rb);
        let (cy, ccb, ccr) = rgb_to_ycbcr(cr, cg, cb);
        let dy = ry - cy;
        let dcb = rcb - ccb;
        let dcr = rcr - ccr;
        mse_y += dy * dy;
        mse_c += 0.5 * (dcb * dcb + dcr * dcr);
        mae_c += 0.5 * (dcb.abs() + dcr.abs());
    }
    let inv = 1.0 / (n as f64);
    (
        psnr_db_f64(mse_rgb * inv),
        psnr_db_f64(mse_y * inv),
        psnr_db_f64(mse_c * inv),
        mae_c * inv,
    )
}

fn luma_at(rgba: &[u8], w: usize, x: usize, y: usize) -> f64 {
    let b = (y * w + x) * 4;
    KR * f64::from(rgba[b]) + KG * f64::from(rgba[b + 1]) + KB * f64::from(rgba[b + 2])
}

fn gaussian_blur_rgba(rgba: &[u8], w: usize, h: usize, sigma: f64) -> Vec<u8> {
    let rad = ((sigma * 3.0).ceil() as usize).max(1);
    let mut k = Vec::with_capacity(rad + 1);
    for d in 0..=rad {
        k.push((-(d as f64 * d as f64) / (2.0 * sigma * sigma)).exp());
    }
    let mut tmp = vec![[0.0_f64; 3]; w * h];
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0.0_f64; 3];
            let mut ws = 0.0;
            for kx in x.saturating_sub(rad)..=(x + rad).min(w - 1) {
                let wt = k[kx.abs_diff(x)];
                let b = (y * w + kx) * 4;
                sum[0] += f64::from(rgba[b]) * wt;
                sum[1] += f64::from(rgba[b + 1]) * wt;
                sum[2] += f64::from(rgba[b + 2]) * wt;
                ws += wt;
            }
            tmp[y * w + x] = [sum[0] / ws, sum[1] / ws, sum[2] / ws];
        }
    }
    let mut out = rgba.to_vec();
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0.0_f64; 3];
            let mut ws = 0.0;
            for ky in y.saturating_sub(rad)..=(y + rad).min(h - 1) {
                let wt = k[ky.abs_diff(y)];
                let px = tmp[ky * w + x];
                sum[0] += px[0] * wt;
                sum[1] += px[1] * wt;
                sum[2] += px[2] * wt;
                ws += wt;
            }
            let b = (y * w + x) * 4;
            out[b] = (sum[0] / ws).round().clamp(0.0, 255.0) as u8;
            out[b + 1] = (sum[1] / ws).round().clamp(0.0, 255.0) as u8;
            out[b + 2] = (sum[2] / ws).round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}

fn region_luma_std(rgba: &[u8], w: usize, x0: usize, y0: usize, x1: usize, y1: usize) -> f64 {
    let mut vals = Vec::new();
    for y in y0..=y1 {
        for x in x0..=x1 {
            vals.push(luma_at(rgba, w, x, y));
        }
    }
    let mean = vals.iter().sum::<f64>() / vals.len() as f64;
    let var = vals.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / vals.len() as f64;
    var.sqrt()
}

fn region_luma_mean(rgba: &[u8], w: usize, x0: usize, y0: usize, x1: usize, y1: usize) -> f64 {
    let mut sum = 0.0;
    let mut count = 0_usize;
    for y in y0..=y1 {
        for x in x0..=x1 {
            sum += luma_at(rgba, w, x, y);
            count += 1;
        }
    }
    sum / count as f64
}

fn stats_bits(s: &PhotoRestorationStats) -> Vec<u64> {
    vec![
        s.luma_noise_reduction_score.to_bits(),
        s.chroma_noise_reduction_score.to_bits(),
        s.estimated_atmospheric_light[0].to_bits(),
        s.estimated_atmospheric_light[1].to_bits(),
        s.estimated_atmospheric_light[2].to_bits(),
        s.mean_transmission.to_bits(),
        s.mean_abs_delta_rgb.to_bits(),
    ]
}

fn assert_stats_bit_exact(a: &PhotoRestorationStats, b: &PhotoRestorationStats, ctx: &str) {
    assert_eq!(a.width, b.width, "{ctx}: width mismatch");
    assert_eq!(a.height, b.height, "{ctx}: height mismatch");
    assert_eq!(
        a.active_pixels, b.active_pixels,
        "{ctx}: active_pixels mismatch"
    );
    assert_eq!(stats_bits(a), stats_bits(b), "{ctx}: f64 bit mismatch");
}

#[test]
fn s1_nlm_beats_matched_gaussian_on_luma_noise_preserving_edges_stripes_and_chroma() {
    let w = 96_usize;
    let h = 96_usize;
    let mut clean = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let (r, g, b) = if y < 32 {
                // Top: flat neutral midtone (noise floor benchmark)
                (128_u8, 128_u8, 128_u8)
            } else if y < 64 {
                // Middle: sharp non-saturated luminance step (60 <-> 190) with high-chroma right half
                if x < 48 {
                    (60, 60, 60)
                } else {
                    (190, 175, 110)
                }
            } else {
                // Bottom: periodic vertical stripe texture (period 4 px)
                let hi = (x / 2) % 2 == 0;
                if hi {
                    (182, 182, 182)
                } else {
                    (86, 86, 86)
                }
            };
            let idx = (y * w + x) * 4;
            clean[idx] = r;
            clean[idx + 1] = g;
            clean[idx + 2] = b;
            clean[idx + 3] = 255;
        }
    }

    // Add deterministic luminance-only Gaussian noise (sigma = 16).
    let mut rng = XorShift64(0x1286_0001_CAFE_BABE);
    let mut noisy = clean.clone();
    for i in 0..(w * h) {
        let delta = (rng.next_gauss() * 16.0).round() as i32;
        let idx = i * 4;
        for c in 0..3 {
            noisy[idx + c] = (i32::from(clean[idx + c]) + delta).clamp(0, 255) as u8;
        }
    }

    let cfg = NlmDenoiseConfig {
        luma_strength: 0.65,
        chroma_strength: 0.0,
        patch_radius: 2,
        search_radius: 6,
    };
    let nlm = denoise_image_nlm(&noisy, w as u32, h as u32, &cfg).expect("NLM succeeds");

    let nlm_flat_std = region_luma_std(&nlm, w, 8, 6, w - 9, 25);
    // Find Gaussian sigma with residual flat-region std <= NLM flat-region std (fair/stronger blur).
    let mut matched_sigma = 0.8_f64;
    let mut gauss = gaussian_blur_rgba(&noisy, w, h, matched_sigma);
    let mut gauss_flat_std = region_luma_std(&gauss, w, 8, 6, w - 9, 25);
    for candidate in [1.0, 1.2, 1.4, 1.6, 1.8, 2.0, 2.4, 2.8, 3.2] {
        let g = gaussian_blur_rgba(&noisy, w, h, candidate);
        let std = region_luma_std(&g, w, 8, 6, w - 9, 25);
        matched_sigma = candidate;
        gauss = g;
        gauss_flat_std = std;
        if std <= nlm_flat_std {
            break;
        }
    }

    let (noisy_psnr, noisy_y_psnr, _, noisy_c_mae) = ycbcr_psnr_and_mae(&clean, &noisy, w, h);
    let (nlm_psnr, nlm_y_psnr, _, nlm_c_mae) = ycbcr_psnr_and_mae(&clean, &nlm, w, h);
    let (gauss_psnr, gauss_y_psnr, _, gauss_c_mae) = ycbcr_psnr_and_mae(&clean, &gauss, w, h);

    let edge_grad = |img: &[u8]| -> f64 {
        let mut s = 0.0;
        for y in 36..60 {
            s += (luma_at(img, w, 48, y) - luma_at(img, w, 47, y)).abs();
        }
        s / 24.0
    };
    let clean_edge = edge_grad(&clean);
    let nlm_edge_retention = edge_grad(&nlm) / clean_edge;
    let gauss_edge_retention = edge_grad(&gauss) / clean_edge;

    let stripe_amp = |img: &[u8]| -> f64 {
        let mut s = 0.0;
        let mut cnt = 0_usize;
        for y in 68..92 {
            for x in 8..(w - 8) {
                if x % 4 == 0 {
                    s += (luma_at(img, w, x, y) - luma_at(img, w, x + 2, y)).abs();
                    cnt += 1;
                }
            }
        }
        s / cnt as f64
    };
    let clean_stripe = stripe_amp(&clean);
    let nlm_stripe_retention = stripe_amp(&nlm) / clean_stripe;
    let gauss_stripe_retention = stripe_amp(&gauss) / clean_stripe;

    println!(
        "[S1] noisy_psnr={noisy_psnr:.2}dB nlm_psnr={nlm_psnr:.2}dB gauss(sigma={matched_sigma:.1})_psnr={gauss_psnr:.2}dB | \
         y_psnr: noisy={noisy_y_psnr:.2} nlm={nlm_y_psnr:.2} gauss={gauss_y_psnr:.2} | \
         flat_std: nlm={nlm_flat_std:.2} gauss={gauss_flat_std:.2} | \
         edge_ret: nlm={nlm_edge_retention:.3} gauss={gauss_edge_retention:.3} | \
         stripe_ret: nlm={nlm_stripe_retention:.3} gauss={gauss_stripe_retention:.3} | \
         chroma_mae: noisy={noisy_c_mae:.5} nlm={nlm_c_mae:.5} gauss={gauss_c_mae:.5}"
    );

    assert!(
        gauss_flat_std <= nlm_flat_std + 1.0,
        "Gaussian comparison must be matched on flat-area noise reduction"
    );
    assert!(
        nlm_y_psnr >= noisy_y_psnr + 4.0,
        "NLM should sharply improve noisy luma PSNR: nlm={nlm_y_psnr:.2} noisy={noisy_y_psnr:.2}"
    );
    assert!(
        nlm_psnr >= gauss_psnr + 3.0,
        "NLM should outperform matched Gaussian PSNR by >=3dB: nlm={nlm_psnr:.2} gauss={gauss_psnr:.2}"
    );
    assert!(
        nlm_edge_retention >= 0.85 && nlm_edge_retention >= gauss_edge_retention + 0.25,
        "NLM must preserve sharp edges far better than matched Gaussian: nlm={nlm_edge_retention:.3} gauss={gauss_edge_retention:.3}"
    );
    assert!(
        nlm_stripe_retention >= 0.75 && nlm_stripe_retention >= gauss_stripe_retention + 0.35,
        "NLM must preserve periodic stripes far better than matched Gaussian: nlm={nlm_stripe_retention:.3} gauss={gauss_stripe_retention:.3}"
    );
    assert!(
        nlm_c_mae <= noisy_c_mae + 0.004 && nlm_c_mae < gauss_c_mae,
        "With chroma_strength=0.0, chroma must not smear across color boundaries: nlm={nlm_c_mae:.5} noisy={noisy_c_mae:.5} gauss={gauss_c_mae:.5}"
    );

    // Zero-strength no-op must be bit-exact including hidden RGB inside alpha=0 pixel.
    let mut with_hidden = noisy.clone();
    with_hidden[0] = 250;
    with_hidden[1] = 17;
    with_hidden[2] = 200;
    with_hidden[3] = 0;
    let noop = denoise_image_nlm(
        &with_hidden,
        w as u32,
        h as u32,
        &NlmDenoiseConfig {
            luma_strength: 0.0,
            chroma_strength: 0.0,
            patch_radius: 2,
            search_radius: 6,
        },
    )
    .expect("zero-strength NLM succeeds");
    assert_eq!(
        noop, with_hidden,
        "Zero-strength NLM must be bit-exact identical"
    );
}

#[test]
fn s2_chroma_only_nlm_crushes_color_noise_while_keeping_luma_intact_and_colors_saturated() {
    let w = 80_usize;
    let h = 80_usize;
    let mut clean = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let (r, g, b) = if y < 40 {
                // High-contrast neutral step edge (65 <-> 185) — unsaturated mid-range
                if x < 40 {
                    (65_u8, 65_u8, 65_u8)
                } else {
                    (185, 185, 185)
                }
            } else if x < 40 {
                // Saturated warm amber patch (unclipped under chroma noise)
                (195, 128, 72)
            } else {
                // Saturated teal-blue patch (unclipped under chroma noise)
                (70, 148, 192)
            };
            let idx = (y * w + x) * 4;
            clean[idx] = r;
            clean[idx + 1] = g;
            clean[idx + 2] = b;
            clean[idx + 3] = 255;
        }
    }

    // Inject pure Cb/Cr noise in non-saturated mid-range (keeps Y nearly exact).
    let mut rng = XorShift64(0x1286_0002_DEAD_BEEF);
    let mut noisy = clean.clone();
    for i in 0..(w * h) {
        let idx = i * 4;
        let (y, cb, cr) = rgb_to_ycbcr(
            f64::from(clean[idx]) / 255.0,
            f64::from(clean[idx + 1]) / 255.0,
            f64::from(clean[idx + 2]) / 255.0,
        );
        let dcb = rng.next_gauss() * 0.065;
        let dcr = rng.next_gauss() * 0.065;
        let (r, g, b) = ycbcr_to_rgb(y, cb + dcb, cr + dcr);
        noisy[idx] = (r * 255.0).round() as u8;
        noisy[idx + 1] = (g * 255.0).round() as u8;
        noisy[idx + 2] = (b * 255.0).round() as u8;
    }

    let cfg = NlmDenoiseConfig {
        luma_strength: 0.0,
        chroma_strength: 0.85,
        patch_radius: 2,
        search_radius: 6,
    };
    let out = denoise_image_nlm(&noisy, w as u32, h as u32, &cfg).expect("chroma NLM succeeds");

    let (_, noisy_y_clean, noisy_c_clean, noisy_c_mae) = ycbcr_psnr_and_mae(&clean, &noisy, w, h);
    let (_, out_y_clean, out_c_clean, out_c_mae) = ycbcr_psnr_and_mae(&clean, &out, w, h);
    let (_, out_y_vs_noisy, _, _) = ycbcr_psnr_and_mae(&noisy, &out, w, h);

    // Measure edge gradient preservation on the top sharp luma edge (x=39 -> 40).
    let edge_grad = |img: &[u8]| -> f64 {
        (6..34)
            .map(|y| (luma_at(img, w, 40, y) - luma_at(img, w, 39, y)).abs())
            .sum::<f64>()
            / 28.0
    };
    let clean_grad = edge_grad(&clean);
    let out_grad_ret = edge_grad(&out) / clean_grad;

    // Anti-desaturation check: mean chroma magnitude on saturated bottom patches.
    let sat_mag = |img: &[u8]| -> f64 {
        let mut s = 0.0;
        let mut cnt = 0_usize;
        for y in 46..74 {
            for x in 6..74 {
                if (36..44).contains(&x) {
                    continue;
                }
                let b = (y * w + x) * 4;
                let (_, cb, cr) = rgb_to_ycbcr(
                    f64::from(img[b]) / 255.0,
                    f64::from(img[b + 1]) / 255.0,
                    f64::from(img[b + 2]) / 255.0,
                );
                s += (cb * cb + cr * cr).sqrt();
                cnt += 1;
            }
        }
        s / cnt as f64
    };
    let clean_sat = sat_mag(&clean);
    let out_sat_ret = sat_mag(&out) / clean_sat;

    println!(
        "[S2] chroma_psnr: noisy={noisy_c_clean:.2}dB out={out_c_clean:.2}dB (+{:.2}dB) | \
         chroma_mae: noisy={noisy_c_mae:.5} out={out_c_mae:.5} | \
         y_psnr_clean: noisy={noisy_y_clean:.2}dB out={out_y_clean:.2}dB | \
         y_psnr_vs_noisy={out_y_vs_noisy:.2}dB | edge_ret={out_grad_ret:.4} | sat_ret={out_sat_ret:.4}",
        out_c_clean - noisy_c_clean
    );

    assert!(
        out_c_clean >= noisy_c_clean + 6.0,
        "Chroma NLM must substantially reduce color noise: noisy={noisy_c_clean:.2} out={out_c_clean:.2}"
    );
    assert!(
        out_c_mae <= noisy_c_mae * 0.50,
        "Chroma MAE must drop by at least 50%: noisy={noisy_c_mae:.5} out={out_c_mae:.5}"
    );
    assert!(
        noisy_y_clean - out_y_clean < 1.0,
        "Luma PSNR loss vs clean must stay < 1.0 dB: noisy={noisy_y_clean:.2} out={out_y_clean:.2}"
    );
    assert!(
        out_y_vs_noisy >= 40.0,
        "Luma PSNR vs noisy input must remain very high: {out_y_vs_noisy:.2} dB"
    );
    assert!(
        out_grad_ret >= 0.97,
        "Luminance edge gradient must stay crisp: {out_grad_ret:.4}"
    );
    assert!(
        (0.90..=1.10).contains(&out_sat_ret),
        "Chroma NLM must preserve saturated patch chroma without desaturating: {out_sat_ret:.4}"
    );
}

#[test]
fn s3_thresholded_sharpen_boosts_edges_without_amplifying_flat_noise_or_halos() {
    let w = 80_usize;
    let h = 64_usize;
    let mut img = vec![0_u8; w * h * 4];
    let mut rng = XorShift64(0x1286_0003_1357_2468);
    for y in 0..h {
        for x in 0..w {
            let v = if y < 32 {
                // Flat region with tiny sub-threshold ripple (±2/255 ≈ ±0.008 < threshold 0.04)
                let jitter = (rng.next_unit() * 4.0 - 2.0).round() as i32;
                (128 + jitter).clamp(0, 255) as u8
            } else {
                // Non-saturated soft ramp edge between 60 and 190 (room above/below to expose halos!)
                match x {
                    0..=36 => 60,
                    37 => 82,
                    38 => 125,
                    39 => 168,
                    _ => 190,
                }
            };
            let idx = (y * w + x) * 4;
            img[idx] = v;
            img[idx + 1] = v;
            img[idx + 2] = v;
            img[idx + 3] = 255;
        }
    }

    let cfg = PhotoDetailConfig {
        sharpen_amount: 1.6,
        sharpen_radius: 1.8,
        sharpen_threshold: 0.04,
        clarity: 0.0,
        dehaze: 0.0,
    };
    let sharp = enhance_photo_detail(&img, w as u32, h as u32, &cfg).expect("sharpen succeeds");

    // Naive unthresholded / unclamped USM baseline for halo comparison.
    let blur = gaussian_blur_rgba(&img, w, h, 1.8);
    let mut naive = img.clone();
    for i in 0..(w * h) {
        let b = i * 4;
        for c in 0..3 {
            let v = f64::from(img[b + c]) + 1.6 * (f64::from(img[b + c]) - f64::from(blur[b + c]));
            naive[b + c] = v.round().clamp(0.0, 255.0) as u8;
        }
    }

    let flat_std_in = region_luma_std(&img, w, 6, 4, w - 7, 26);
    let flat_std_out = region_luma_std(&sharp, w, 6, 4, w - 7, 26);
    let flat_std_naive = region_luma_std(&naive, w, 6, 4, w - 7, 26);

    let edge_grad = |buf: &[u8]| -> f64 {
        (36..58)
            .map(|y| (luma_at(buf, w, 39, y) - luma_at(buf, w, 37, y)).abs())
            .sum::<f64>()
            / 22.0
    };
    let grad_in = edge_grad(&img);
    let grad_out = edge_grad(&sharp);

    let max_halo = |buf: &[u8]| -> f64 {
        let mut worst = 0.0_f64;
        for y in 36..58 {
            for x in 20..60 {
                let lv = luma_at(buf, w, x, y);
                let over = (lv - 190.0).max(0.0);
                let under = (60.0 - lv).max(0.0);
                worst = worst.max(over.max(under));
            }
        }
        worst
    };
    let halo_out = max_halo(&sharp);
    let halo_naive = max_halo(&naive);

    println!(
        "[S3] flat_std: in={flat_std_in:.4} sharp={flat_std_out:.4} naive={flat_std_naive:.4} | \
         edge_grad: in={grad_in:.2} sharp={grad_out:.2} | \
         max_halo: sharp={halo_out:.2} naive={halo_naive:.2}"
    );

    assert!(
        flat_std_out <= flat_std_in + 1e-6,
        "Sub-threshold flat noise must not be amplified: in={flat_std_in:.4} out={flat_std_out:.4}"
    );
    assert!(
        grad_out >= grad_in + 10.0,
        "Sharpen must significantly steepen the non-saturated edge: in={grad_in:.2} out={grad_out:.2}"
    );
    assert!(
        halo_naive >= 15.0 && halo_out <= 6.0 && halo_out <= halo_naive * 0.30,
        "Halo overshoot must stay strongly suppressed vs naive USM: sharp={halo_out:.2} naive={halo_naive:.2}"
    );
}

#[test]
fn s4_clarity_is_midtone_weighted_symmetric_and_clip_safe() {
    let w = 96_usize;
    let h = 96_usize;
    let mut img = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let ripple = if (x / 2 + y / 2) % 2 == 0 {
                12_i32
            } else {
                -12_i32
            };
            let base = if y < 32 {
                // Shadows band
                24_i32
            } else if y < 64 {
                // Midtones band
                128_i32
            } else {
                // Highlights band
                232_i32
            };
            let v = (base + ripple).clamp(0, 255) as u8;
            let idx = (y * w + x) * 4;
            img[idx] = v;
            img[idx + 1] = v;
            img[idx + 2] = v;
            img[idx + 3] = 255;
        }
    }

    let neutral = enhance_photo_detail(
        &img,
        w as u32,
        h as u32,
        &PhotoDetailConfig {
            clarity: 0.0,
            ..Default::default()
        },
    )
    .expect("zero clarity succeeds");
    assert_eq!(neutral, img, "clarity=0.0 must be bit-exact");

    let pos = enhance_photo_detail(
        &img,
        w as u32,
        h as u32,
        &PhotoDetailConfig {
            clarity: 0.6,
            ..Default::default()
        },
    )
    .expect("positive clarity succeeds");
    let neg = enhance_photo_detail(
        &img,
        w as u32,
        h as u32,
        &PhotoDetailConfig {
            clarity: -0.6,
            ..Default::default()
        },
    )
    .expect("negative clarity succeeds");

    let sh_in = region_luma_std(&img, w, 8, 6, w - 9, 25);
    let sh_pos = region_luma_std(&pos, w, 8, 6, w - 9, 25);
    let mid_in = region_luma_std(&img, w, 8, 38, w - 9, 57);
    let mid_pos = region_luma_std(&pos, w, 8, 38, w - 9, 57);
    let mid_neg = region_luma_std(&neg, w, 8, 38, w - 9, 57);
    let hi_in = region_luma_std(&img, w, 8, 70, w - 9, 89);
    let hi_pos = region_luma_std(&pos, w, 8, 70, w - 9, 89);

    let d_sh = (sh_pos - sh_in).abs();
    let d_mid_pos = mid_pos - mid_in;
    let d_mid_neg = mid_in - mid_neg;
    let d_hi = (hi_pos - hi_in).abs();

    let mean_in = region_luma_mean(&img, w, 8, 38, w - 9, 57);
    let mean_pos = region_luma_mean(&pos, w, 8, 38, w - 9, 57);
    let mean_neg = region_luma_mean(&neg, w, 8, 38, w - 9, 57);

    let clipped_count = |buf: &[u8]| -> usize {
        buf.as_chunks::<4>()
            .0
            .iter()
            .filter(|px| px[0] == 0 || px[0] == 255)
            .count()
    };

    println!(
        "[S4] mid_std: in={mid_in:.2} +0.6={mid_pos:.2} ({d_mid_pos:+.2}) -0.6={mid_neg:.2} ({:-.2}) | \
         band_deltas: shadow={d_sh:.2} mid={d_mid_pos:.2} highlight={d_hi:.2} | \
         mid_mean_drift: pos={:+.2} neg={:+.2} | clipped={}/{}/{}",
        -d_mid_neg,
        mean_pos - mean_in,
        mean_neg - mean_in,
        clipped_count(&img),
        clipped_count(&pos),
        clipped_count(&neg)
    );

    assert!(
        d_mid_pos >= 2.0 && d_mid_neg >= 2.0,
        "Clarity +/-0.6 must meaningfully shift midtone contrast: +{d_mid_pos:.2} / -{d_mid_neg:.2}"
    );
    assert!(
        d_mid_pos > d_sh * 1.5 && d_mid_pos > d_hi * 1.5,
        "Clarity must emphasize midtones over shadows/highlights: sh={d_sh:.2} mid={d_mid_pos:.2} hi={d_hi:.2}"
    );
    let ratio = d_mid_pos / d_mid_neg;
    assert!(
        (0.70..=1.35).contains(&ratio),
        "Positive/negative clarity contrast delta should remain balanced: ratio={ratio:.3}"
    );
    assert!(
        (mean_pos - mean_in).abs() <= 1.5 && (mean_neg - mean_in).abs() <= 1.5,
        "Clarity must not drift midtone mean luminance"
    );
    assert_eq!(
        clipped_count(&pos),
        clipped_count(&img),
        "Midtone clarity must not introduce black crush or highlight clipping"
    );
}

#[test]
fn s5_dehaze_recovers_colored_atmospheric_light_and_nonuniform_transmission_without_black_crush() {
    let w = 96_usize;
    let h = 96_usize;
    let true_atm = [0.80_f64, 0.85_f64, 0.92_f64]; // Non-pure-white cool atmospheric haze
    let mut clean = vec![0_u8; w * h * 4];
    let mut hazy = vec![0_u8; w * h * 4];

    for y in 0..h {
        // Non-uniform transmission map: dense hazy sky/horizon near top (t=0.18..0.32),
        // moderate haze mid-ground (t=0.32..0.58), clearer foreground (t=0.58..0.82).
        let t = 0.18 + 0.64 * (y as f64 / (h - 1) as f64);
        for x in 0..w {
            let (r, g, b): (f64, f64, f64) = if y < 20 {
                // Pale distant horizon cloud/sky band under thick atmospheric haze
                (0.76, 0.80, 0.86)
            } else if (x / 16 + y / 16) % 2 == 0 {
                // Dark rich foliage/stone shadow (still non-black)
                (0.10, 0.22, 0.14)
            } else {
                // Warm sunlit brick / object
                (0.72, 0.36, 0.18)
            };
            let idx = (y * w + x) * 4;
            clean[idx] = (r * 255.0).round() as u8;
            clean[idx + 1] = (g * 255.0).round() as u8;
            clean[idx + 2] = (b * 255.0).round() as u8;
            clean[idx + 3] = 255;

            hazy[idx] = ((r * t + true_atm[0] * (1.0 - t)) * 255.0).round() as u8;
            hazy[idx + 1] = ((g * t + true_atm[1] * (1.0 - t)) * 255.0).round() as u8;
            hazy[idx + 2] = ((b * t + true_atm[2] * (1.0 - t)) * 255.0).round() as u8;
            hazy[idx + 3] = 255;
        }
    }

    let cfg = PhotoRestorationConfig {
        denoise: NlmDenoiseConfig {
            luma_strength: 0.0,
            chroma_strength: 0.0,
            patch_radius: 2,
            search_radius: 4,
        },
        detail: PhotoDetailConfig {
            dehaze: 0.90,
            ..Default::default()
        },
    };
    let res = restore_photo_rgba(&hazy, w as u32, h as u32, &cfg).expect("dehaze succeeds");

    let mae_rmse = |buf: &[u8]| -> (f64, f64) {
        let mut s_abs = 0.0;
        let mut s_sq = 0.0;
        let n = (w * h * 3) as f64;
        for i in 0..(w * h * 4) {
            if i % 4 == 3 {
                continue;
            }
            let d = (f64::from(buf[i]) - f64::from(clean[i])).abs();
            s_abs += d;
            s_sq += d * d;
        }
        (s_abs / n, (s_sq / n).sqrt())
    };
    let (hazy_mae, hazy_rmse) = mae_rmse(&hazy);
    let (out_mae, out_rmse) = mae_rmse(&res.rgba8);

    let hazy_std = region_luma_std(&hazy, w, 0, 0, w - 1, h - 1);
    let out_std = region_luma_std(&res.rgba8, w, 0, 0, w - 1, h - 1);

    let mean_sat = |buf: &[u8]| -> f64 {
        let mut s = 0.0;
        for i in 0..(w * h) {
            let b = i * 4;
            let (_, cb, cr) = rgb_to_ycbcr(
                f64::from(buf[b]) / 255.0,
                f64::from(buf[b + 1]) / 255.0,
                f64::from(buf[b + 2]) / 255.0,
            );
            s += (cb * cb + cr * cr).sqrt();
        }
        s / (w * h) as f64
    };
    let hazy_sat = mean_sat(&hazy);
    let out_sat = mean_sat(&res.rgba8);

    // Full dehaze = 1.0 black-crush check.
    let full = restore_photo_rgba(
        &hazy,
        w as u32,
        h as u32,
        &PhotoRestorationConfig {
            denoise: cfg.denoise,
            detail: PhotoDetailConfig {
                dehaze: 1.0,
                ..Default::default()
            },
        },
    )
    .expect("full dehaze succeeds");
    let crushed = full
        .rgba8
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|p| p[0] == 0 && p[1] == 0 && p[2] == 0)
        .count();
    let crush_ratio = crushed as f64 / (w * h) as f64;

    // Direct horizon/depth boundary halo check (y = 14..26 spans sky/horizon y<20 and foreground y>=20).
    // If Guided Filter clamps negative linear slope `a < 0`, transmission spikes near 1.0 on both sides,
    // leaving haze residue (huge MAE) around the horizon edge instead of clearing it.
    let band_mae = |buf: &[u8]| -> f64 {
        let mut s = 0.0;
        let mut cnt = 0_usize;
        for y in 14..26 {
            for x in 0..w {
                let b = (y * w + x) * 4;
                for c in 0..3 {
                    s += (f64::from(buf[b + c]) - f64::from(clean[b + c])).abs();
                    cnt += 1;
                }
            }
        }
        s / cnt as f64
    };
    let hazy_band_mae = band_mae(&hazy);
    let out_band_mae = band_mae(&res.rgba8);

    let est_a = res.stats.estimated_atmospheric_light;
    println!(
        "[S5] mae: hazy={hazy_mae:.2} out={out_mae:.2} | rmse: hazy={hazy_rmse:.2} out={out_rmse:.2} | \
         edge_band_mae: hazy={hazy_band_mae:.2} out={out_band_mae:.2} | \
         contrast_std: hazy={hazy_std:.2} out={out_std:.2} | sat: hazy={hazy_sat:.4} out={out_sat:.4} | \
         est_A=[{:.3},{:.3},{:.3}] true_A=[{:.3},{:.3},{:.3}] | mean_t={:.3} | full_crush={:.3}%",
        est_a[0], est_a[1], est_a[2], true_atm[0], true_atm[1], true_atm[2],
        res.stats.mean_transmission, crush_ratio * 100.0
    );

    assert!(
        out_mae <= hazy_mae * 0.55 && out_rmse <= hazy_rmse * 0.60,
        "Dehaze must dramatically reduce MAE/RMSE vs hazy input: hazy=({hazy_mae:.2},{hazy_rmse:.2}) out=({out_mae:.2},{out_rmse:.2})"
    );
    assert!(
        out_band_mae <= hazy_band_mae * 0.50,
        "Dehaze guided filter must clear haze across horizon/depth boundary without bright-halo spike: hazy={hazy_band_mae:.2} out={out_band_mae:.2}"
    );
    assert!(
        out_std >= hazy_std * 1.4,
        "Dehaze must restore contrast: hazy={hazy_std:.2} out={out_std:.2}"
    );
    assert!(
        out_sat >= hazy_sat * 1.4,
        "Dehaze must restore saturation: hazy={hazy_sat:.4} out={out_sat:.4}"
    );
    for c in 0..3 {
        assert!(
            (est_a[c] - true_atm[c]).abs() <= 0.12,
            "Estimated atmospheric light channel {c} too far from true A: est={est_a:?} true={true_atm:?}"
        );
    }
    assert!(
        est_a[2] > est_a[0],
        "Estimated atmospheric light should preserve cool blue-tinted hue: {est_a:?}"
    );
    assert!(
        res.stats.mean_transmission > 0.15 && res.stats.mean_transmission < 0.90,
        "mean_transmission out of expected hazy range: {}",
        res.stats.mean_transmission
    );
    assert!(
        crush_ratio <= 0.05,
        "Dehaze=1.0 must guard against black crush: ratio={crush_ratio:.4}"
    );
}

#[test]
fn s6_pipeline_order_real_stats_and_bit_exact_determinism() {
    let w = 48_usize;
    let h = 48_usize;
    let mut rng = XorShift64(0x1286_0006_ABCD_EF01);
    let mut img = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let base = if x < 24 { 95.0 } else { 180.0 };
            let r = (base * 0.7 + 0.3 * 220.0 + rng.next_gauss() * 14.0).clamp(0.0, 255.0) as u8;
            let g = (base * 0.7 + 0.3 * 210.0 + rng.next_gauss() * 14.0).clamp(0.0, 255.0) as u8;
            let b = (base * 0.7 + 0.3 * 230.0 + rng.next_gauss() * 18.0).clamp(0.0, 255.0) as u8;
            let idx = (y * w + x) * 4;
            img[idx] = r;
            img[idx + 1] = g;
            img[idx + 2] = b;
            img[idx + 3] = 255;
        }
    }

    // All-zero config: bit-exact output and exact neutral stats.
    let zero_cfg = PhotoRestorationConfig {
        denoise: NlmDenoiseConfig {
            luma_strength: 0.0,
            chroma_strength: 0.0,
            patch_radius: 2,
            search_radius: 4,
        },
        detail: PhotoDetailConfig {
            sharpen_amount: 0.0,
            sharpen_radius: 1.2,
            sharpen_threshold: 0.02,
            clarity: 0.0,
            dehaze: 0.0,
        },
    };
    let zres = restore_photo_rgba(&img, w as u32, h as u32, &zero_cfg).expect("zero config");
    assert_eq!(zres.rgba8, img);
    assert_eq!(zres.stats.mean_abs_delta_rgb.to_bits(), 0.0_f64.to_bits());
    assert_eq!(
        zres.stats.luma_noise_reduction_score.to_bits(),
        0.0_f64.to_bits()
    );
    assert_eq!(
        zres.stats.chroma_noise_reduction_score.to_bits(),
        0.0_f64.to_bits()
    );
    assert_eq!(zres.stats.mean_transmission.to_bits(), 1.0_f64.to_bits());

    let cfg = PhotoRestorationConfig {
        denoise: NlmDenoiseConfig {
            luma_strength: 0.45,
            chroma_strength: 0.65,
            patch_radius: 2,
            search_radius: 4,
        },
        detail: PhotoDetailConfig {
            dehaze: 0.45,
            clarity: 0.30,
            sharpen_amount: 0.80,
            sharpen_radius: 1.2,
            sharpen_threshold: 0.03,
        },
    };

    let run1 = restore_photo_rgba(&img, w as u32, h as u32, &cfg).expect("run1");
    let run2 = restore_photo_rgba(&img, w as u32, h as u32, &cfg).expect("run2");
    assert_eq!(run1.rgba8, run2.rgba8, "Determinism: RGBA bytes must match");
    assert_stats_bit_exact(&run1.stats, &run2.stats, "Determinism");

    // Must match chained denoise -> enhance_photo_detail bit-exact.
    let step1 = denoise_image_nlm(&img, w as u32, h as u32, &cfg.denoise).expect("step1");
    let step2 = enhance_photo_detail(&step1, w as u32, h as u32, &cfg.detail).expect("step2");
    assert_eq!(
        run1.rgba8, step2,
        "Pipeline must match denoise -> detail chain bit-exact"
    );

    // Non-stub real-effect stats assertions.
    assert_eq!(run1.stats.width, w as u32);
    assert_eq!(run1.stats.height, h as u32);
    assert_eq!(run1.stats.active_pixels, (w * h) as u64);
    assert!(run1.stats.luma_noise_reduction_score > 0.20);
    assert!(run1.stats.luma_noise_reduction_score <= 1.0);
    assert!(run1.stats.chroma_noise_reduction_score > 0.20);
    assert!(run1.stats.chroma_noise_reduction_score <= 1.0);
    assert!(run1.stats.mean_transmission > 0.15 && run1.stats.mean_transmission < 1.0);
    assert!(run1.stats.mean_abs_delta_rgb > 1.0);

    println!(
        "[S6] active={} luma_nr={:.3} chroma_nr={:.3} mean_t={:.3} mean_delta={:.2} | chain_bit_exact=true det_bits_exact=true",
        run1.stats.active_pixels,
        run1.stats.luma_noise_reduction_score,
        run1.stats.chroma_noise_reduction_score,
        run1.stats.mean_transmission,
        run1.stats.mean_abs_delta_rgb
    );
}

#[test]
fn s7_straight_alpha_isolation_edge_dims_and_all_api_error_guards() {
    // 7.1 Hidden RGB perturbation invariance across opaque AND semi-transparent borders + no darkening.
    let w = 32_usize;
    let h = 32_usize;
    let make_alpha_img = |hidden: [u8; 3]| -> Vec<u8> {
        let mut buf = vec![0_u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                if x < 12 {
                    // Completely transparent with arbitrary hidden RGB
                    buf[idx] = hidden[0];
                    buf[idx + 1] = hidden[1];
                    buf[idx + 2] = hidden[2];
                    buf[idx + 3] = 0;
                } else if x < 16 {
                    // Semi-transparent constant-color border directly adjacent to alpha=0
                    buf[idx] = 180;
                    buf[idx + 1] = 150;
                    buf[idx + 2] = 120;
                    buf[idx + 3] = 128;
                } else {
                    // Opaque interior with slight texture + edge
                    let base = if (x / 4 + y / 4) % 2 == 0 {
                        170_u8
                    } else {
                        110_u8
                    };
                    buf[idx] = base;
                    buf[idx + 1] = base.saturating_sub(15);
                    buf[idx + 2] = base.saturating_add(10);
                    buf[idx + 3] = 255;
                }
            }
        }
        buf
    };
    let img_a = make_alpha_img([255, 0, 0]);
    let img_b = make_alpha_img([0, 255, 0]);

    let cfg = PhotoRestorationConfig {
        denoise: NlmDenoiseConfig {
            luma_strength: 0.5,
            chroma_strength: 0.6,
            patch_radius: 2,
            search_radius: 4,
        },
        detail: PhotoDetailConfig {
            dehaze: 0.5,
            clarity: 0.4,
            sharpen_amount: 1.0,
            sharpen_radius: 1.5,
            sharpen_threshold: 0.02,
        },
    };
    let out_a = restore_photo_rgba(&img_a, w as u32, h as u32, &cfg).expect("alpha A");
    let out_b = restore_photo_rgba(&img_b, w as u32, h as u32, &cfg).expect("alpha B");
    assert_stats_bit_exact(&out_a.stats, &out_b.stats, "Alpha perturbation stats");

    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) * 4;
            // Alpha channel strictly preserved everywhere.
            assert_eq!(out_a.rgba8[idx + 3], img_a[idx + 3]);
            assert_eq!(out_b.rgba8[idx + 3], img_b[idx + 3]);
            if img_a[idx + 3] == 0 {
                // Hidden RGB preserved bit-exact.
                assert_eq!(&out_a.rgba8[idx..idx + 4], &img_a[idx..idx + 4]);
                assert_eq!(&out_b.rgba8[idx..idx + 4], &img_b[idx..idx + 4]);
            } else {
                // Active pixels (opaque + semi-transparent border) strictly invariant to hidden RGB.
                assert_eq!(
                    &out_a.rgba8[idx..idx + 4],
                    &out_b.rgba8[idx..idx + 4],
                    "Hidden RGB leaked at ({x},{y})"
                );
            }
        }
    }

    // Constant-color semi-transparent region adjacent to alpha=0 must not darken under individual filters.
    let mut const_semi = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) * 4;
            if x < 16 {
                const_semi[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
            } else {
                const_semi[idx..idx + 4].copy_from_slice(&[180, 150, 120, 128]);
            }
        }
    }
    let semi_nlm = denoise_image_nlm(&const_semi, w as u32, h as u32, &cfg.denoise).unwrap();
    let semi_det = enhance_photo_detail(&const_semi, w as u32, h as u32, &cfg.detail).unwrap();
    for y in 0..h {
        for x in 16..w {
            let idx = (y * w + x) * 4;
            assert_eq!(
                &semi_nlm[idx..idx + 4],
                &[180, 150, 120, 128],
                "NLM darkened semi-transparent border at ({x},{y})"
            );
            assert_eq!(
                &semi_det[idx..idx + 4],
                &[180, 150, 120, 128],
                "Detail filter darkened semi-transparent border at ({x},{y})"
            );
        }
    }

    // 7.2 Tiny/odd dimensions, boundary patch/search radius combos, extreme tones, full transparency.
    for (tw, th) in [(1_u32, 1_u32), (3, 3), (65, 47)] {
        for (pr, sr) in [(3_u32, 10_u32), (3, 2)] {
            let tcfg = PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.5,
                    chroma_strength: 0.5,
                    patch_radius: pr,
                    search_radius: sr,
                },
                detail: cfg.detail,
            };
            for fill in [[0_u8, 0, 0, 255], [255, 255, 255, 255], [201, 45, 99, 0]] {
                let mut buf = Vec::with_capacity((tw * th * 4) as usize);
                for _ in 0..(tw * th) {
                    buf.extend_from_slice(&fill);
                }
                let res = restore_photo_rgba(&buf, tw, th, &tcfg).expect("tiny/extreme ok");
                assert_eq!(res.rgba8.len(), buf.len());
                assert!(res.stats.mean_transmission.is_finite());
                assert!(res.stats.mean_abs_delta_rgb.is_finite());
                assert!(res.stats.luma_noise_reduction_score.is_finite());
                assert!(res.stats.chroma_noise_reduction_score.is_finite());
                if fill[3] == 0 {
                    assert_eq!(
                        res.rgba8, buf,
                        "All-transparent image must be bit-exact including hidden RGB"
                    );
                }
            }
        }
    }

    // 7.3 Exhaustive error rejection across ALL 3 APIs — INCLUDING zero-strength no-op configs!
    let zero_denoise = NlmDenoiseConfig {
        luma_strength: 0.0,
        chroma_strength: 0.0,
        patch_radius: 2,
        search_radius: 4,
    };
    let zero_detail = PhotoDetailConfig {
        sharpen_amount: 0.0,
        sharpen_radius: 1.2,
        sharpen_threshold: 0.02,
        clarity: 0.0,
        dehaze: 0.0,
    };
    let zero_full = PhotoRestorationConfig {
        denoise: zero_denoise,
        detail: zero_detail,
    };
    let valid_buf = vec![128_u8; 4 * 4 * 4];

    let bad_dims: Vec<(u32, u32, &[u8])> = vec![
        (0, 4, &[]),
        (4, 0, &[]),
        (4, 4, &valid_buf[..10]),
        (65_536, 65_536, &[]),
        (u32::MAX, 2, &[]),
        (4097, 4096, &[]),
        (MAX_PHOTO_RESTORATION_PIXELS as u32 + 1, 1, &[]),
    ];
    for (bw, bh, buf) in bad_dims {
        assert!(matches!(
            denoise_image_nlm(buf, bw, bh, &zero_denoise),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            enhance_photo_detail(buf, bw, bh, &zero_detail),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            restore_photo_rgba(buf, bw, bh, &zero_full),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    let non_finite = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY];
    let mut bad_denoise = vec![
        NlmDenoiseConfig {
            luma_strength: -0.01,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            luma_strength: 1.01,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            chroma_strength: -0.1,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            chroma_strength: 1.1,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            patch_radius: 0,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            patch_radius: 4,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            search_radius: 1,
            ..zero_denoise
        },
        NlmDenoiseConfig {
            search_radius: 11,
            ..zero_denoise
        },
    ];
    for nf in non_finite {
        bad_denoise.push(NlmDenoiseConfig {
            luma_strength: nf,
            ..zero_denoise
        });
        bad_denoise.push(NlmDenoiseConfig {
            chroma_strength: nf,
            ..zero_denoise
        });
    }
    for bc in bad_denoise {
        assert!(matches!(
            denoise_image_nlm(&valid_buf, 4, 4, &bc),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            restore_photo_rgba(
                &valid_buf,
                4,
                4,
                &PhotoRestorationConfig {
                    denoise: bc,
                    detail: zero_detail
                }
            ),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    let mut bad_detail = vec![
        PhotoDetailConfig {
            sharpen_amount: -0.01,
            ..zero_detail
        },
        PhotoDetailConfig {
            sharpen_amount: 2.01,
            ..zero_detail
        },
        PhotoDetailConfig {
            sharpen_radius: 0.49,
            ..zero_detail
        },
        PhotoDetailConfig {
            sharpen_radius: 5.01,
            ..zero_detail
        },
        PhotoDetailConfig {
            sharpen_threshold: -0.001,
            ..zero_detail
        },
        PhotoDetailConfig {
            sharpen_threshold: 0.26,
            ..zero_detail
        },
        PhotoDetailConfig {
            clarity: -1.01,
            ..zero_detail
        },
        PhotoDetailConfig {
            clarity: 1.01,
            ..zero_detail
        },
        PhotoDetailConfig {
            dehaze: -0.01,
            ..zero_detail
        },
        PhotoDetailConfig {
            dehaze: 1.01,
            ..zero_detail
        },
    ];
    for nf in non_finite {
        bad_detail.push(PhotoDetailConfig {
            sharpen_amount: nf,
            ..zero_detail
        });
        bad_detail.push(PhotoDetailConfig {
            sharpen_radius: nf,
            ..zero_detail
        });
        bad_detail.push(PhotoDetailConfig {
            sharpen_threshold: nf,
            ..zero_detail
        });
        bad_detail.push(PhotoDetailConfig {
            clarity: nf,
            ..zero_detail
        });
        bad_detail.push(PhotoDetailConfig {
            dehaze: nf,
            ..zero_detail
        });
    }
    for bc in bad_detail {
        assert!(matches!(
            enhance_photo_detail(&valid_buf, 4, 4, &bc),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            restore_photo_rgba(
                &valid_buf,
                4,
                4,
                &PhotoRestorationConfig {
                    denoise: zero_denoise,
                    detail: bc
                }
            ),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    println!("[S7] alpha_perturbation_invariant=true semi_border_no_darken=true tiny_odd_extreme=ok error_guards=all_rejected");
}
