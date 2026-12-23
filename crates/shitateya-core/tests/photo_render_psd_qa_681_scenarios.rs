//! 利用者シナリオ: 写真描画エンジン・変形マスク・文字縁取り・18種ブレンド・PSD互換性の総合品質検証（Issue #681）
//!
//! 正本: docs/system/scenarios/photo-render-psd-qa-681.md

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use image::{Rgba, RgbaImage};
use psd::{ColorMode, Psd, PsdDepth};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{BlendMode, CanvasSpec};
use shitateya_core::features::render::domain::blend_modes::{
    blend_linear_rgb, blend_separable_channel,
};
use shitateya_core::features::render::domain::color_space::LinearRgba;
use shitateya_core::features::render::domain::effects::apply_rounded_mask_in_transform;
use shitateya_core::features::render::domain::vector_layer::{
    paint_text_layer, render_shape_layer, ShapeKindSpec, ShapeRenderSpec, TextAlignSpec,
    TextCoverageMask, TextRenderSpec, VectorPlacement,
};
use shitateya_core::features::render::domain::{
    apply_alpha_mask, apply_brush_stroke, build_retouch_psd_document, build_selection_mask,
    composite_retouch_scene, export_psd_bytes, psd_blend_mode_key, transform_layer_to_canvas,
    AlphaMaskSpec, BrushPoint, BrushStrokeSpec, BrushTarget, DecodedLayerImage, LayerEffectSpec,
    LayerTransformSpec, LinearCanvas, ProLayerSpec, PsdExportDocument, PsdExportLayer,
    RenderAdjustment, RenderBlendMode, RenderError, RetouchLayerSpec, RetouchRenderRequest,
    SelectionSpec,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photo_qa_681_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("temp dir created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn retouch_layer(id: &str, blend_mode_key: &str, opacity: f64, visible: bool) -> RetouchLayerSpec {
    RetouchLayerSpec::from(ProLayerSpec {
        id: id.to_string(),
        visible,
        opacity,
        blend_mode_key: blend_mode_key.to_string(),
        source_path: None,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: Vec::new(),
    })
}

fn run_with_timeout<F, T>(label: &str, timeout: Duration, f: F) -> T
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(timeout)
        .unwrap_or_else(|_| panic!("{label} がタイムアウトしました（{timeout:?}）"))
}

fn read_u16_be(buf: &[u8], pos: &mut usize) -> u16 {
    let v = u16::from_be_bytes([buf[*pos], buf[*pos + 1]]);
    *pos += 2;
    v
}

fn read_i16_be(buf: &[u8], pos: &mut usize) -> i16 {
    let v = i16::from_be_bytes([buf[*pos], buf[*pos + 1]]);
    *pos += 2;
    v
}

fn read_u32_be(buf: &[u8], pos: &mut usize) -> u32 {
    let v = u32::from_be_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]);
    *pos += 4;
    v
}

fn read_i32_be(buf: &[u8], pos: &mut usize) -> i32 {
    let v = i32::from_be_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]);
    *pos += 4;
    v
}

#[derive(Debug)]
struct StrictPsdLayerMeta {
    name: String,
    blend_key: [u8; 4],
    opacity: u8,
    flags: u8,
}

fn verify_psd_binary_strict(
    bytes: &[u8],
    expected_w: u32,
    expected_h: u32,
) -> Vec<StrictPsdLayerMeta> {
    let mut pos = 0usize;
    assert_eq!(&bytes[pos..pos + 4], b"8BPS", "header signature");
    pos += 4;
    assert_eq!(read_u16_be(bytes, &mut pos), 1, "PSD version 1");
    assert_eq!(&bytes[pos..pos + 6], &[0u8; 6], "reserved zeros");
    pos += 6;
    assert_eq!(read_u16_be(bytes, &mut pos), 4, "RGBA 4 channels");
    assert_eq!(read_u32_be(bytes, &mut pos), expected_h, "height");
    assert_eq!(read_u32_be(bytes, &mut pos), expected_w, "width");
    assert_eq!(read_u16_be(bytes, &mut pos), 8, "8-bit depth");
    assert_eq!(read_u16_be(bytes, &mut pos), 3, "RGB color mode");
    assert_eq!(pos, 26, "header size");

    let color_mode_len = read_u32_be(bytes, &mut pos) as usize;
    assert_eq!(color_mode_len, 0);
    pos += color_mode_len;

    let res_len = read_u32_be(bytes, &mut pos) as usize;
    assert_eq!(res_len, 28);
    pos += res_len;

    let section_len = read_u32_be(bytes, &mut pos) as usize;
    let section_end = pos + section_len;
    let mut metas = Vec::new();
    if section_len > 0 {
        let layer_info_len = read_u32_be(bytes, &mut pos) as usize;
        assert_eq!(layer_info_len % 2, 0, "layer info length must be even");
        let layer_info_end = pos + layer_info_len;
        let signed_count = read_i16_be(bytes, &mut pos);
        assert!(
            signed_count < 0,
            "negative layer count signals merged alpha"
        );
        let count = usize::from(signed_count.unsigned_abs());
        let mut channel_sizes = Vec::with_capacity(count);
        for _ in 0..count {
            let top = read_i32_be(bytes, &mut pos);
            let left = read_i32_be(bytes, &mut pos);
            let bottom = read_i32_be(bytes, &mut pos);
            let right = read_i32_be(bytes, &mut pos);
            let lw = u32::try_from(right - left).expect("positive width");
            let lh = u32::try_from(bottom - top).expect("positive height");
            assert_eq!(read_u16_be(bytes, &mut pos), 4);
            let mut sum_ch = 0usize;
            for expected_cid in [-1i16, 0, 1, 2] {
                assert_eq!(read_i16_be(bytes, &mut pos), expected_cid);
                let clen = read_u32_be(bytes, &mut pos) as usize;
                assert_eq!(clen, 2 + (lw as usize) * (lh as usize));
                sum_ch += clen;
            }
            channel_sizes.push(sum_ch);
            assert_eq!(&bytes[pos..pos + 4], b"8BIM");
            pos += 4;
            let blend_key: [u8; 4] = bytes[pos..pos + 4].try_into().expect("4CC");
            pos += 4;
            let opacity = bytes[pos];
            assert_eq!(bytes[pos + 1], 0, "clipping");
            let flags = bytes[pos + 2];
            assert_eq!(bytes[pos + 3], 0, "filler");
            pos += 4;
            let extra_len = read_u32_be(bytes, &mut pos) as usize;
            let extra_end = pos + extra_len;
            assert_eq!(read_u32_be(bytes, &mut pos), 0, "mask len");
            assert_eq!(read_u32_be(bytes, &mut pos), 0, "ranges len");
            let pascal_len = usize::from(bytes[pos]);
            let pascal_padded = (1 + pascal_len + 3) & !3;
            assert_eq!(pascal_padded % 4, 0, "Pascal 4-byte alignment");
            pos += pascal_padded;
            assert_eq!(&bytes[pos..pos + 4], b"8BIM");
            pos += 4;
            assert_eq!(&bytes[pos..pos + 4], b"luni");
            pos += 4;
            let luni_len = read_u32_be(bytes, &mut pos) as usize;
            assert_eq!(luni_len % 4, 0, "luni 4-byte alignment");
            let luni_end = pos + luni_len;
            let utf16_units = read_u32_be(bytes, &mut pos) as usize;
            let mut u16_buf = Vec::with_capacity(utf16_units);
            for _ in 0..utf16_units {
                u16_buf.push(read_u16_be(bytes, &mut pos));
            }
            let name = String::from_utf16(&u16_buf).expect("valid UTF-16BE");
            assert!(pos <= luni_end);
            pos = luni_end;
            assert_eq!(pos, extra_end, "extra data exact length");
            metas.push(StrictPsdLayerMeta {
                name,
                blend_key,
                opacity,
                flags,
            });
        }
        for sum_ch in channel_sizes {
            pos += sum_ch;
        }
        if pos < layer_info_end {
            assert_eq!(layer_info_end - pos, 1);
            assert_eq!(bytes[pos], 0);
            pos += 1;
        }
        assert_eq!(pos, layer_info_end);
        assert_eq!(read_u32_be(bytes, &mut pos), 0, "global mask len");
    }
    assert_eq!(pos, section_end);
    assert_eq!(read_u16_be(bytes, &mut pos), 0, "merged raw compression");
    let merged_bytes = (expected_w as usize) * (expected_h as usize) * 4;
    assert_eq!(pos + merged_bytes, bytes.len(), "exact EOF consumption");
    metas
}

fn assert_all_finite_canvas(canvas: &LinearCanvas, label: &str) {
    assert!(
        canvas.all_pixels_finite(),
        "{label}: canvas contains non-finite (NaN/Inf) LinearRgba pixel(s)"
    );
}

fn transition_width_row(rgba: &[u8], w: u32, y: u32, x0: u32, x1: u32) -> (usize, bool, bool) {
    let mut partial = 0usize;
    let mut saw_zero = false;
    let mut saw_full = false;
    for x in x0..x1 {
        let a = rgba[((y * w + x) * 4 + 3) as usize];
        if a == 0 {
            saw_zero = true;
        } else if a == 255 {
            saw_full = true;
        } else {
            partial += 1;
        }
    }
    (partial, saw_zero, saw_full)
}

fn transition_width_col(rgba: &[u8], w: u32, x: u32, y0: u32, y1: u32) -> (usize, bool, bool) {
    let mut partial = 0usize;
    let mut saw_zero = false;
    let mut saw_full = false;
    for y in y0..y1 {
        let a = rgba[((y * w + x) * 4 + 3) as usize];
        if a == 0 {
            saw_zero = true;
        } else if a == 255 {
            saw_full = true;
        } else {
            partial += 1;
        }
    }
    (partial, saw_zero, saw_full)
}

/// シナリオ 1: 画面外へ大きく延びるブラシ線でも停止・メモリ肥大化せず画面内が正しく描かれる
#[test]
fn s1_huge_offcanvas_brush_strokes_finish_fast_and_render_accurately() {
    // ケース A: 極大座標の水平横断（従来は f32 pos += step 丸め落ちで無限ループ）
    let (canvas_a, elapsed_a) =
        run_with_timeout("s1_case_a_horizontal_huge", Duration::from_secs(2), || {
            let start = Instant::now();
            let mut c = LinearCanvas::solid(64, 64, LinearRgba::TRANSPARENT).expect("canvas");
            apply_brush_stroke(
                &mut c,
                &BrushStrokeSpec {
                    target: BrushTarget::Paint,
                    points: vec![
                        BrushPoint::new(-20_000_000.0, 32.0),
                        BrushPoint::new(20_000_000.0, 32.0),
                    ],
                    radius_px: 4.0,
                    hardness: 1.0,
                    opacity: 1.0,
                    color_hex: "#00ff00".to_string(),
                    spacing: 0.1,
                    selection: None,
                },
            )
            .expect("case A brush stroke");
            (c, start.elapsed())
        });
    assert!(
        elapsed_a < Duration::from_secs(1),
        "ケース A は 1 秒未満で完了すべき: {elapsed_a:?}"
    );
    for x in [0, 32, 63] {
        let px = canvas_a.sample_srgb_pixel(x, 32).expect("px");
        assert!(
            px[1] >= 240 && px[0] <= 10 && px[2] <= 10 && px[3] == 255,
            "ケース A ({x}, 32) は鮮やかな緑であるべき: {px:?}"
        );
    }
    assert_eq!(canvas_a.sample_srgb_pixel(32, 4).expect("px")[3], 0);

    // ケース B: 完全画面外の極大座標線
    let (canvas_b, elapsed_b) = run_with_timeout(
        "s1_case_b_completely_offcanvas",
        Duration::from_secs(2),
        || {
            let start = Instant::now();
            let mut c = LinearCanvas::solid(64, 64, LinearRgba::TRANSPARENT).expect("canvas");
            apply_brush_stroke(
                &mut c,
                &BrushStrokeSpec {
                    target: BrushTarget::Paint,
                    points: vec![
                        BrushPoint::new(100_000.0, 100_000.0),
                        BrushPoint::new(25_000_000.0, 100_000.0),
                    ],
                    radius_px: 2.0,
                    hardness: 1.0,
                    opacity: 1.0,
                    color_hex: "#ff0000".to_string(),
                    spacing: 0.1,
                    selection: None,
                },
            )
            .expect("case B brush stroke");
            (c, start.elapsed())
        },
    );
    assert!(
        elapsed_b < Duration::from_secs(1),
        "ケース B は 1 秒未満で完了すべき: {elapsed_b:?}"
    );
    assert!(
        canvas_b.to_rgba8().iter().all(|&b| b == 0),
        "ケース B は全画素未変更（完全透明）であるべき"
    );

    // ケース C: 通常画面内の筆圧グラデーション線（透明レイヤー単体）
    let mut canvas_c = LinearCanvas::solid(64, 64, LinearRgba::TRANSPARENT).expect("canvas");
    apply_brush_stroke(
        &mut canvas_c,
        &BrushStrokeSpec {
            target: BrushTarget::Paint,
            points: vec![
                BrushPoint::with_pressure(8.0, 16.0, 0.25),
                BrushPoint::with_pressure(56.0, 16.0, 1.0),
            ],
            radius_px: 4.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#00ff00".to_string(),
            spacing: 0.25,
            selection: None,
        },
    )
    .expect("case C brush stroke");
    let start_a = canvas_c.sample_srgb_pixel(8, 16).expect("px")[3];
    let end_a = canvas_c.sample_srgb_pixel(56, 16).expect("px")[3];
    assert!(
        end_a > start_a.saturating_add(120),
        "ケース C は終点アルファが開始側より明確に大きいべき: start_a={start_a}, end_a={end_a}"
    );

    // ケース D: 極大座標で筆圧変化あり
    let (canvas_d, elapsed_d) =
        run_with_timeout("s1_case_d_huge_pressure", Duration::from_secs(2), || {
            let start = Instant::now();
            let mut c = LinearCanvas::solid(64, 64, LinearRgba::TRANSPARENT).expect("canvas");
            apply_brush_stroke(
                &mut c,
                &BrushStrokeSpec {
                    target: BrushTarget::Paint,
                    points: vec![
                        BrushPoint::with_pressure(-10_000_000.0, 48.0, 0.0),
                        BrushPoint::with_pressure(10_000_000.0, 48.0, 1.0),
                    ],
                    radius_px: 3.0,
                    hardness: 1.0,
                    opacity: 1.0,
                    color_hex: "#00ff00".to_string(),
                    spacing: 0.2,
                    selection: None,
                },
            )
            .expect("case D brush stroke");
            (c, start.elapsed())
        });
    assert!(elapsed_d < Duration::from_secs(1));
    let mid_a = canvas_d.sample_srgb_pixel(32, 48).expect("px")[3];
    assert!(
        (100..=155).contains(&mid_a),
        "ケース D 中央 (32, 48) のアルファは中間値 (100..=155) であるべき: {mid_a}"
    );

    // ケース E: 斜め極大座標線・Paint と MaskHide 双方
    let ((paint_e, mask_e), elapsed_e) =
        run_with_timeout("s1_case_e_diagonal_huge", Duration::from_secs(2), || {
            let start = Instant::now();
            let mut cp = LinearCanvas::solid(64, 64, LinearRgba::TRANSPARENT).expect("canvas");
            apply_brush_stroke(
                &mut cp,
                &BrushStrokeSpec {
                    target: BrushTarget::Paint,
                    points: vec![
                        BrushPoint::new(-20_000_000.0, -20_000_000.0),
                        BrushPoint::new(20_000_000.0, 20_000_000.0),
                    ],
                    radius_px: 4.0,
                    hardness: 1.0,
                    opacity: 1.0,
                    color_hex: "#00ff00".to_string(),
                    spacing: 0.2,
                    selection: None,
                },
            )
            .expect("case E paint");

            let mut cm = LinearCanvas::solid(64, 64, LinearRgba::from_srgb_u8(255, 0, 0, 255))
                .expect("canvas");
            apply_brush_stroke(
                &mut cm,
                &BrushStrokeSpec {
                    target: BrushTarget::MaskHide,
                    points: vec![
                        BrushPoint::new(-20_000_000.0, -20_000_000.0),
                        BrushPoint::new(20_000_000.0, 20_000_000.0),
                    ],
                    radius_px: 4.0,
                    hardness: 1.0,
                    opacity: 1.0,
                    color_hex: "#000000".to_string(),
                    spacing: 0.2,
                    selection: None,
                },
            )
            .expect("case E mask hide");
            ((cp, cm), start.elapsed())
        });
    assert!(elapsed_e < Duration::from_secs(1));
    let ep_mid = paint_e.sample_srgb_pixel(32, 32).expect("px");
    assert!(
        ep_mid[1] >= 240 && ep_mid[3] == 255,
        "case E paint mid: {ep_mid:?}"
    );
    assert_eq!(paint_e.sample_srgb_pixel(4, 60).expect("px")[3], 0);
    assert_eq!(mask_e.sample_srgb_pixel(32, 32).expect("px")[3], 0);
    assert_eq!(
        mask_e.sample_srgb_pixel(4, 60).expect("px"),
        [255, 0, 0, 255]
    );
}

/// シナリオ 2: 極小寸法・大座標の楕円選択で色崩れ（黒抜け・透明化・ぼかし汚染）が起きない
#[test]
fn s2_extreme_ellipse_selection_never_produces_nan_or_corrupts_blur() {
    let orange = [230u8, 120, 40, 255];
    let orange_img = DecodedLayerImage {
        width: 64,
        height: 64,
        rgba8: RgbaImage::from_pixel(64, 64, Rgba(orange)).into_raw(),
    };

    let eval_with_sel = |sel: SelectionSpec| -> LinearCanvas {
        let mask = build_selection_mask(64, 64, &sel).expect("build selection mask");
        for &v in mask.values() {
            assert!(
                v.is_finite() && (0.0..=1.0).contains(&v),
                "楕円選択マスク値が有限 [0.0, 1.0] でありません: {v}"
            );
        }
        let mut layer = retouch_layer("orange", "normal", 1.0, true).with_selection(sel);
        layer.base.adjustment.exposure = 1.0;
        layer
            .base
            .effects
            .push(LayerEffectSpec::GaussianBlur { radius: 4.0 });
        composite_retouch_scene(
            &RetouchRenderRequest {
                project_id: "s2".to_string(),
                revision: 1,
                width: 64,
                height: 64,
                background_hex: "#00000000".to_string(),
                layers: vec![layer],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                tone_curve: None,
                selection: None,
                crop: None,
            },
            &[Some(orange_img.clone())],
        )
        .expect("composite")
    };

    // ケース A: 極小幅 & 極小高さ（feather=0.0 は全域差分 0、feather=10.0 は NaN・黒抜けゼロかつ遠方差分 0）
    for sel in [
        SelectionSpec::ellipse(32.0, 32.0, 1e-20, 20.0, 0.0),
        SelectionSpec::ellipse(32.0, 32.0, 20.0, 1e-20, 0.0),
    ] {
        let out = eval_with_sel(sel);
        let rgba = out.to_rgba8();
        for px in rgba.as_chunks::<4>().0 {
            assert_eq!(
                px, &orange,
                "ケース A (feather=0) は元色と完全一致（差分 0）であるべき"
            );
        }
    }
    let out_a_feathered = eval_with_sel(SelectionSpec::ellipse(32.0, 32.0, 1e-20, 20.0, 10.0));
    assert_eq!(
        out_a_feathered.sample_srgb_pixel(0, 0).expect("corner"),
        orange,
        "ケース A (feather=10) の遠方画素は元色と完全一致であるべき"
    );
    for px in out_a_feathered.to_rgba8().as_chunks::<4>().0 {
        assert!(
            px[0] >= orange[0] && px[3] == 255,
            "ケース A (feather=10) で黒抜け・透明化があってはならない: {px:?}"
        );
    }

    // ケース B: 大座標オフセット
    let out_b = eval_with_sel(SelectionSpec::ellipse(-1e20, 0.0, 20.0, 20.0, 5.0));
    for px in out_b.to_rgba8().as_chunks::<4>().0 {
        assert_eq!(px, &orange, "ケース B は元色と完全一致（差分 0）であるべき");
    }

    // ケース C: 極小幅かつ反転（far corner は完全選択で露出上昇、全域不透明・黒抜けゼロ）
    let mut sel_c = SelectionSpec::ellipse(32.0, 32.0, 1e-20, 20.0, 10.0);
    sel_c.inverted = true;
    let out_c = eval_with_sel(sel_c);
    assert!(out_c.sample_srgb_pixel(0, 0).expect("corner")[0] > orange[0]);
    for px in out_c.to_rgba8().as_chunks::<4>().0 {
        assert!(
            px[0] >= orange[0] && px[3] == 255,
            "ケース C は全域不透明かつ黒抜けゼロであるべき: {px:?}"
        );
    }

    // ケース D: 通常サイズの楕円
    let out_d = eval_with_sel(SelectionSpec::ellipse(16.0, 16.0, 32.0, 32.0, 4.0));
    let center_d = out_d.sample_srgb_pixel(32, 32).expect("center");
    let corner_d = out_d.sample_srgb_pixel(0, 0).expect("corner");
    assert!(center_d[0] > orange[0] && center_d[3] == 255);
    assert_eq!(corner_d, orange);
}

/// シナリオ 3: 大座標・微小差分の線形グラデーション（および矩形・放射状）マスクで透明化／色崩れが起きない
#[test]
fn s3_large_coord_alpha_masks_preserve_f64_precision_and_alpha_bounds() {
    let blue = LinearRgba::from_srgb_u8(40, 100, 220, 255);
    let make_canvas = || {
        let mut c = LinearCanvas::solid(64, 64, blue).expect("canvas");
        // x == 0 の列を完全透明対照として設定
        let mut rgba = c.to_rgba8();
        for y in 0..64 {
            let idx = (y * 64 * 4) as usize;
            rgba[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
        }
        c = LinearCanvas::from_decoded(&DecodedLayerImage {
            width: 64,
            height: 64,
            rgba8: rgba,
        })
        .expect("from_decoded");
        c
    };

    // ケース A: 単精度丸め落ちする大座標の線形グラデーション（非反転 -> x>=1 は不透明青を維持）
    let mut ca = make_canvas();
    apply_alpha_mask(
        &mut ca,
        &AlphaMaskSpec::LinearGradient {
            start_x: 1e20,
            start_y: 0.0,
            end_x: 1e20 + 1e10,
            end_y: 0.0,
            invert: false,
        },
    )
    .expect("case A linear gradient");
    assert_all_finite_canvas(&ca, "s3_case_a");
    for y in 0..64 {
        assert_eq!(ca.sample_srgb_pixel(0, y).expect("px")[3], 0);
        for x in 1..64 {
            assert_eq!(
                ca.sample_srgb_pixel(x, y).expect("px"),
                [40, 100, 220, 255],
                "ケース A ({x}, {y}) は不透明青を維持すべき"
            );
        }
    }

    // ケース B: 同大座標で invert: true -> x>=1 は A == 0
    let mut cb = make_canvas();
    apply_alpha_mask(
        &mut cb,
        &AlphaMaskSpec::LinearGradient {
            start_x: 1e20,
            start_y: 0.0,
            end_x: 1e20 + 1e10,
            end_y: 0.0,
            invert: true,
        },
    )
    .expect("case B linear gradient invert");
    assert_all_finite_canvas(&cb, "s3_case_b");
    assert_eq!(cb.sample_srgb_pixel(0, 32).expect("px")[3], 0);
    for x in 1..64 {
        assert_eq!(cb.sample_srgb_pixel(x, 32).expect("px")[3], 0);
    }

    // ケース C: 通常の左→右線形グラデーション
    let mut cc = make_canvas();
    apply_alpha_mask(
        &mut cc,
        &AlphaMaskSpec::LinearGradient {
            start_x: 0.0,
            start_y: 0.5,
            end_x: 1.0,
            end_y: 0.5,
            invert: false,
        },
    )
    .expect("case C linear gradient");
    assert_all_finite_canvas(&cc, "s3_case_c");
    assert_eq!(cc.sample_srgb_pixel(0, 32).expect("px")[3], 0);
    assert!(cc.sample_srgb_pixel(1, 32).expect("px")[3] >= 245);
    let mid_a = cc.sample_srgb_pixel(32, 32).expect("px")[3];
    assert!((100..=155).contains(&mid_a), "case C mid_a={mid_a}");
    assert!(cc.sample_srgb_pixel(63, 32).expect("px")[3] <= 5);

    // ケース D: Rect / RadialVignette 大座標・単精度丸め落ち
    for (invert, expected_a) in [(false, 0u8), (true, 255u8)] {
        let mut cr = make_canvas();
        apply_alpha_mask(
            &mut cr,
            &AlphaMaskSpec::Rect {
                x: 1e20,
                y: 0.0,
                width: 1e10,
                height: 1e10,
                feather: 0.0,
                invert,
            },
        )
        .expect("case D rect");
        assert_all_finite_canvas(&cr, "s3_case_d_rect");
        assert_eq!(cr.sample_srgb_pixel(0, 32).expect("px")[3], 0);
        assert_eq!(cr.sample_srgb_pixel(32, 32).expect("px")[3], expected_a);
    }
    for (invert, expected_a) in [(false, 255u8), (true, 0u8)] {
        let mut cv = make_canvas();
        apply_alpha_mask(
            &mut cv,
            &AlphaMaskSpec::RadialVignette {
                center_x: 0.5,
                center_y: 0.5,
                inner_radius: 1e10,
                outer_radius: 1e10 + 1.0,
                invert,
            },
        )
        .expect("case D vignette");
        assert_all_finite_canvas(&cv, "s3_case_d_vignette");
        assert_eq!(cv.sample_srgb_pixel(0, 32).expect("px")[3], 0);
        assert_eq!(cv.sample_srgb_pixel(32, 32).expect("px")[3], expected_a);
    }
}

/// シナリオ 4: 極小倍率の変形が安全に拒否され、拡大・縮小・非等比・回転変形の角丸切り抜き縁が画面上で均一に滑らかになる
#[test]
fn s4_min_scale_rejected_and_rounded_mask_aa_is_canvas_uniform() {
    let src =
        LinearCanvas::solid(16, 16, LinearRgba::from_srgb_u8(255, 255, 255, 255)).expect("src");

    let bad_transforms = [
        LayerTransformSpec {
            scale_x: 1e-40,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: 1.0,
            scale_y: 5e-5,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: 1e-20,
            scale_y: 1e-20,
            flip_x: true,
            flip_y: true,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: 0.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: -1.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: f64::NAN,
            ..Default::default()
        },
    ];
    for (idx, tr) in bad_transforms.iter().enumerate() {
        assert!(
            matches!(
                transform_layer_to_canvas(&src, 16, 16, tr),
                Err(RenderError::InvalidRequest(_))
            ),
            "bad transform #{idx} should be rejected: {tr:?}"
        );
        let mut req = RetouchRenderRequest {
            project_id: "s4_bad".to_string(),
            revision: 1,
            width: 16,
            height: 16,
            background_hex: "#000000".to_string(),
            layers: vec![retouch_layer("l", "normal", 1.0, true)],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        };
        req.layers[0].base.transform = tr.clone();
        assert!(matches!(
            req.validate(),
            Err(RenderError::InvalidRequest(_))
        ));

        let mut work = src.clone();
        assert!(matches!(
            apply_rounded_mask_in_transform(&mut work, 16, 16, tr, 4.0),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // 正規下限 scale = 1e-4 は受理
    let min_ok = LayerTransformSpec {
        scale_x: 1e-4,
        scale_y: 1e-4,
        ..Default::default()
    };
    let ok_canvas = transform_layer_to_canvas(&src, 16, 16, &min_ok).expect("min scale ok");
    assert_all_finite_canvas(&ok_canvas, "s4_min_ok");

    // VectorPlacement 直接極小倍率でも NaN・パニックなし（RoundedRect / Ellipse 両方）
    let degenerate_vp = VectorPlacement::new(
        16,
        16,
        16,
        16,
        &LayerTransformSpec {
            scale_x: 1e-40,
            scale_y: 1e-40,
            ..Default::default()
        },
    );
    for kind in [ShapeKindSpec::RoundedRect, ShapeKindSpec::Ellipse] {
        let shape_out = render_shape_layer(
            &ShapeRenderSpec {
                kind,
                fill_hex: Some("#ffffff".to_string()),
                stroke_hex: None,
                stroke_width: 0.0,
                corner_radius: 4.0,
                width_px: None,
                height_px: None,
            },
            &degenerate_vp,
        )
        .expect("degenerate vector placement should not panic");
        assert_all_finite_canvas(&shape_out, "s4_degenerate_vp");
    }

    // 角丸切り抜き（RoundedMask）の画面基準 AA 遷移幅確認
    let white = LinearRgba::from_srgb_u8(255, 255, 255, 255);
    let run_rounded = |sw: u32, sh: u32, sx: f64, sy: f64, ox: f64, oy: f64, rot: f64, r: f64| {
        let img = LinearCanvas::solid(sw, sh, white).expect("img");
        let tr = LayerTransformSpec {
            offset_x: ox,
            offset_y: oy,
            scale_x: sx,
            scale_y: sy,
            rotation_deg: rot,
            flip_x: false,
            flip_y: false,
        };
        let mut c = transform_layer_to_canvas(&img, 200, 200, &tr).expect("transform");
        apply_rounded_mask_in_transform(&mut c, sw, sh, &tr, r).expect("rounded mask");
        c
    };

    // 1. 拡大 (4.0x)
    let up = run_rounded(40, 40, 4.0, 4.0, 0.35, 0.35, 0.0, 4.0);
    let up_rgba = up.to_rgba8();
    let (up_px, up_zero, up_full) = transition_width_row(&up_rgba, 200, 100, 0, 50);
    assert!(
        up_zero && up_full && (1..=2).contains(&up_px),
        "拡大 4x 時の左辺 AA 幅は 1..=2px であるべき（ぼやけ禁止）: partial={up_px}"
    );
    assert_eq!(up.sample_srgb_pixel(22, 22).expect("corner")[3], 0);
    assert_eq!(up.sample_srgb_pixel(100, 100).expect("center")[3], 255);

    // 2. 縮小 (0.25x) — 複数端数オフセットで二値化しないこと
    let mut saw_any_aa = false;
    for offset in [0.0, 0.25, 0.35, 0.5, 0.75] {
        let dn = run_rounded(640, 640, 0.25, 0.25, offset, offset, 0.0, 64.0);
        let dn_rgba = dn.to_rgba8();
        let (dn_px, dn_zero, dn_full) = transition_width_row(&dn_rgba, 200, 100, 0, 50);
        assert!(
            dn_zero && dn_full && dn_px <= 2,
            "縮小 0.25x offset={offset}: partial={dn_px}"
        );
        if offset == 0.35 {
            assert!(
                dn_px >= 1,
                "縮小 0.25x offset=0.35 は滑らかな中間アルファを持つべき"
            );
        }
        if dn_px >= 1 {
            saw_any_aa = true;
        }
        assert_eq!(dn.sample_srgb_pixel(22, 22).expect("corner")[3], 0);
        assert_eq!(dn.sample_srgb_pixel(100, 100).expect("center")[3], 255);
    }
    assert!(saw_any_aa);

    // 3. 非等比変形 (scale_x=4.0, scale_y=0.5)
    let aniso = run_rounded(40, 320, 4.0, 0.5, 0.35, 0.35, 0.0, 4.0);
    let aniso_rgba = aniso.to_rgba8();
    let (ax_px, ax_zero, ax_full) = transition_width_row(&aniso_rgba, 200, 100, 0, 50);
    let (ay_px, ay_zero, ay_full) = transition_width_col(&aniso_rgba, 200, 100, 0, 50);
    assert!(
        ax_zero && ax_full && (1..=2).contains(&ax_px),
        "非等比 縦辺 AA 幅は 1..=2px であるべき: partial={ax_px}"
    );
    assert!(
        ay_zero && ay_full && (1..=2).contains(&ay_px),
        "非等比 横辺 AA 幅は 1..=2px であるべき: partial={ay_px}"
    );
    assert_eq!(aniso.sample_srgb_pixel(20, 20).expect("corner")[3], 0);
    assert_eq!(aniso.sample_srgb_pixel(100, 100).expect("center")[3], 255);

    // 4. 回転 30°
    let rot = run_rounded(80, 80, 1.5, 1.5, 0.0, 0.0, 30.0, 12.0);
    assert_all_finite_canvas(&rot, "s4_rot");
    let rot_rgba = rot.to_rgba8();
    let (rot_px, rot_zero, rot_full) = transition_width_row(&rot_rgba, 200, 100, 0, 100);
    assert!(
        rot_zero && rot_full && rot_px <= 2,
        "回転 30° 斜め辺の AA 遷移幅は 2px 以下であるべき: partial={rot_px}"
    );

    // 5. 調整レイヤーの RoundedMask でも破綻なし
    let mut adj = retouch_layer("adj_round", "normal", 1.0, true).as_adjustment();
    adj.base.adjustment.exposure = 1.0;
    adj.base
        .effects
        .push(LayerEffectSpec::RoundedMask { radius_px: 12.0 });
    let adj_out = composite_retouch_scene(
        &RetouchRenderRequest {
            project_id: "s4_adj".to_string(),
            revision: 1,
            width: 64,
            height: 64,
            background_hex: "#406080".to_string(),
            layers: vec![adj],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        },
        &[None],
    )
    .expect("adj rounded mask");
    assert_eq!(
        adj_out.sample_srgb_pixel(0, 0).expect("corner"),
        [0x40, 0x60, 0x80, 255]
    );
    assert!(adj_out.sample_srgb_pixel(32, 32).expect("center")[0] > 0x40);
}

/// シナリオ 5: 過大な文字縁取り幅や寸法不一致の文字入力でも異常終了・欠けを起こさない
#[test]
fn s5_huge_text_outline_width_and_mismatched_coverage_length() {
    let w = 64u32;
    let h = 64u32;
    let mut coverage = vec![0.0_f32; (w * h) as usize];
    for y in 24..40 {
        for x in 24..40 {
            coverage[(y * w + x) as usize] = 1.0;
        }
    }
    let mask = TextCoverageMask {
        width: w,
        height: h,
        coverage,
    };
    let vp = VectorPlacement::new(w, h, w, h, &LayerTransformSpec::default());

    let paint_with_width = |outline_width: f64| {
        paint_text_layer(
            &mask,
            &TextRenderSpec {
                text: "A".to_string(),
                font_family: "sans-serif".to_string(),
                font_size: 24.0,
                color_hex: "#ffffff".to_string(),
                align: TextAlignSpec::Center,
                line_height: 1.2,
                outline_color_hex: Some("#ff0000".to_string()),
                outline_width,
            },
            &vp,
        )
    };

    // 過大 outline_width: 1e20 および f64::MAX (f32::INFINITY 経路)
    for huge in [1e20_f64, f64::MAX] {
        let out = paint_with_width(huge).expect("huge outline should not panic");
        for (cx, cy) in [(0, 0), (63, 0), (0, 63), (63, 63)] {
            let px = out.sample_srgb_pixel(cx, cy).expect("corner");
            assert!(
                px[0] >= 240 && px[1] <= 10 && px[2] <= 10 && px[3] == 255,
                "outline_width={huge} 四隅 ({cx},{cy}) は縁取り赤であるべき: {px:?}"
            );
        }
        let center = out.sample_srgb_pixel(32, 32).expect("center");
        assert!(
            center[0] >= 240 && center[1] >= 240 && center[2] >= 240 && center[3] == 255,
            "outline_width={huge} 中央は本文白であるべき: {center:?}"
        );
    }

    // 過大 outline_width + 退化 VectorPlacement (scale = 1e-40 -> mean_scale = 0.0) でも NaN なし
    let degenerate_vp = VectorPlacement::new(
        w,
        h,
        w,
        h,
        &LayerTransformSpec {
            scale_x: 1e-40,
            scale_y: 1e-40,
            ..Default::default()
        },
    );
    let degenerate_text = paint_text_layer(
        &mask,
        &TextRenderSpec {
            text: "A".to_string(),
            font_family: "sans-serif".to_string(),
            font_size: 24.0,
            color_hex: "#ffffff".to_string(),
            align: TextAlignSpec::Center,
            line_height: 1.2,
            outline_color_hex: Some("#ff0000".to_string()),
            outline_width: f64::MAX,
        },
        &degenerate_vp,
    )
    .expect("degenerate text outline should not panic or NaN");
    assert_all_finite_canvas(&degenerate_text, "s5_degenerate_text_outline");

    // 通常 outline_width = 12.0: 10px 先は赤、15px 先・四隅は透明
    let normal = paint_with_width(12.0).expect("normal outline");
    let at_10 = normal.sample_srgb_pixel(14, 32).expect("10px");
    assert!(
        at_10[0] >= 240 && at_10[3] >= 200,
        "10px 先は縁取り赤: {at_10:?}"
    );
    assert_eq!(normal.sample_srgb_pixel(9, 32).expect("15px")[3], 0);
    assert_eq!(normal.sample_srgb_pixel(0, 0).expect("corner")[3], 0);

    // 不正長 TextCoverageMask::coverage（不足 10 / 超過 257）
    let vp16 = VectorPlacement::new(16, 16, 16, 16, &LayerTransformSpec::default());
    let spec = TextRenderSpec {
        text: "A".to_string(),
        font_family: "sans-serif".to_string(),
        font_size: 12.0,
        color_hex: "#ffffff".to_string(),
        align: TextAlignSpec::Left,
        line_height: 1.0,
        outline_color_hex: None,
        outline_width: 0.0,
    };
    for bad_len in [10usize, 257usize] {
        let bad_mask = TextCoverageMask {
            width: 16,
            height: 16,
            coverage: vec![0.5; bad_len],
        };
        assert!(
            matches!(
                paint_text_layer(&bad_mask, &spec, &vp16),
                Err(RenderError::InvalidRequest(_))
            ),
            "bad coverage.len()={bad_len} は Err(InvalidRequest) を返すべき"
        );
    }
}

/// シナリオ 6: 全18種ブレンドモードの極値・半透明合成と PSD バイナリ往復の完全整合
#[test]
fn s6_all_18_blend_modes_and_psd_roundtrip_extremes() {
    let modes: [(RenderBlendMode, &str, BlendMode); 18] = [
        (RenderBlendMode::Normal, "normal", BlendMode::Normal),
        (RenderBlendMode::Multiply, "multiply", BlendMode::Multiply),
        (RenderBlendMode::Screen, "screen", BlendMode::Screen),
        (RenderBlendMode::Overlay, "overlay", BlendMode::Overlay),
        (RenderBlendMode::Darken, "darken", BlendMode::Darken),
        (RenderBlendMode::Lighten, "lighten", BlendMode::Lighten),
        (
            RenderBlendMode::SoftLight,
            "soft_light",
            BlendMode::SoftLight,
        ),
        (
            RenderBlendMode::HardLight,
            "hard_light",
            BlendMode::HardLight,
        ),
        (
            RenderBlendMode::ColorDodge,
            "color_dodge",
            BlendMode::ColorDodge,
        ),
        (
            RenderBlendMode::ColorBurn,
            "color_burn",
            BlendMode::ColorBurn,
        ),
        (
            RenderBlendMode::LinearDodge,
            "linear_dodge",
            BlendMode::LinearDodge,
        ),
        (
            RenderBlendMode::LinearBurn,
            "linear_burn",
            BlendMode::LinearBurn,
        ),
        (
            RenderBlendMode::Difference,
            "difference",
            BlendMode::Difference,
        ),
        (
            RenderBlendMode::Exclusion,
            "exclusion",
            BlendMode::Exclusion,
        ),
        (RenderBlendMode::Hue, "hue", BlendMode::Hue),
        (
            RenderBlendMode::Saturation,
            "saturation",
            BlendMode::Saturation,
        ),
        (RenderBlendMode::Color, "color", BlendMode::Color),
        (
            RenderBlendMode::Luminosity,
            "luminosity",
            BlendMode::Luminosity,
        ),
    ];

    // 1. 極値・半透明・Porter-Duff アルファ保存
    let levels = [0.0_f32, 0.25, 0.5, 0.75, 1.0];
    for &(mode, _, _) in &modes {
        for &d in &levels {
            for &s in &levels {
                let out = blend_linear_rgb(mode, [d, 1.0 - d, 0.5], [s, 0.5, 1.0 - s]);
                for ch in out {
                    assert!(
                        ch.is_finite() && ch >= 0.0,
                        "{mode:?} produced invalid {out:?}"
                    );
                }
            }
        }
        for (da, sa) in [(0.5_f32, 0.5_f32), (0.0, 0.5), (0.5, 0.0)] {
            let mut canvas =
                LinearCanvas::solid(2, 2, LinearRgba::new(0.2, 0.6, 0.9, da)).expect("c");
            let top = LinearCanvas::solid(2, 2, LinearRgba::new(0.8, 0.3, 0.1, sa)).expect("t");
            canvas.blend_over(&top, 1.0, mode);
            let px = canvas.sample_srgb_pixel(0, 0).expect("px");
            let exp_a = ((sa + da * (1.0 - sa)) * 255.0).round();
            assert!(
                (f32::from(px[3]) - exp_a).abs() <= 1.0,
                "{mode:?} da={da} sa={sa}: expected alpha ~{exp_a}, got {}",
                px[3]
            );
        }
    }

    assert_eq!(
        blend_separable_channel(RenderBlendMode::ColorDodge, 0.0, 1.0),
        0.0
    );
    assert_eq!(
        blend_separable_channel(RenderBlendMode::ColorDodge, 0.5, 1.0),
        1.0
    );
    assert_eq!(
        blend_separable_channel(RenderBlendMode::ColorBurn, 1.0, 0.0),
        1.0
    );
    assert_eq!(
        blend_separable_channel(RenderBlendMode::ColorBurn, 0.5, 0.0),
        0.0
    );
    assert_eq!(
        blend_separable_channel(RenderBlendMode::Normal, 0.5, 2.0),
        1.0,
        "blend_separable_channel(Normal) must clamp to [0.0, 1.0] like all other separable modes"
    );

    // 非退化確認: Normal 以外の 17 種が代表色ペアで Normal と明確に異なり、対向モード同士も異なる
    let rep_dst = [0.25_f32, 0.65, 0.4];
    let rep_src = [0.85_f32, 0.2, 0.75];
    let normal_out = blend_linear_rgb(RenderBlendMode::Normal, rep_dst, rep_src);
    for &(mode, _, _) in &modes[1..] {
        let out = blend_linear_rgb(mode, rep_dst, rep_src);
        let diff = (0..3)
            .map(|c| (out[c] - normal_out[c]).abs())
            .fold(0.0_f32, f32::max);
        assert!(
            diff >= 0.05,
            "モード {mode:?} が Normal とほぼ同一です（誤フォールバック疑い）: out={out:?}, normal={normal_out:?}"
        );
    }
    for (a, b) in [
        (RenderBlendMode::Multiply, RenderBlendMode::Screen),
        (RenderBlendMode::Darken, RenderBlendMode::Lighten),
        (RenderBlendMode::ColorDodge, RenderBlendMode::ColorBurn),
        (RenderBlendMode::LinearDodge, RenderBlendMode::LinearBurn),
        (RenderBlendMode::Hue, RenderBlendMode::Saturation),
        (RenderBlendMode::Color, RenderBlendMode::Luminosity),
    ] {
        let out_a = blend_linear_rgb(a, rep_dst, rep_src);
        let out_b = blend_linear_rgb(b, rep_dst, rep_src);
        let diff = (0..3)
            .map(|c| (out_a[c] - out_b[c]).abs())
            .fold(0.0_f32, f32::max);
        assert!(diff >= 0.05, "対向モード {a:?} と {b:?} が区別できません");
    }

    // 2. PSD 極限寸法 (1x1, 17x13)・0 レイヤー・全非表示
    for (w, h) in [(1u32, 1u32), (17u32, 13u32)] {
        let empty = PsdExportDocument {
            width: w,
            height: h,
            layers: Vec::new(),
            flattened_rgba8: vec![42u8; (w * h * 4) as usize],
        };
        let bytes = export_psd_bytes(&empty).expect("empty odd PSD");
        verify_psd_binary_strict(&bytes, w, h);
        let parsed = Psd::from_bytes(&bytes).expect("parse empty odd PSD");
        assert_eq!((parsed.width(), parsed.height()), (w, h));
        assert_eq!(parsed.layers().len(), 0);
    }

    let hidden_req = RetouchRenderRequest {
        project_id: "s6_all_hidden".to_string(),
        revision: 1,
        width: 17,
        height: 13,
        background_hex: "#204060".to_string(),
        layers: vec![
            {
                let mut l = retouch_layer("h_vis_false", "normal", 1.0, false);
                l.solid_fill_hex = Some("#ff0000".to_string());
                l.base.effects.push(LayerEffectSpec::DropShadow {
                    offset_x: 3.0,
                    offset_y: 3.0,
                    blur_radius: 2.0,
                    color_hex: "#00ff00".to_string(),
                    opacity: 1.0,
                });
                l.base.effects.push(LayerEffectSpec::StrokeBorder {
                    width_px: 2.0,
                    color_hex: "#0000ff".to_string(),
                    opacity: 1.0,
                });
                l.base
                    .effects
                    .push(LayerEffectSpec::RoundedMask { radius_px: 4.0 });
                l
            },
            {
                let mut l = retouch_layer("h_opacity_zero", "normal", 0.0, true);
                l.solid_fill_hex = Some("#ffff00".to_string());
                l
            },
        ],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let hidden_doc =
        build_retouch_psd_document(&hidden_req, &[None, None], Some(&["  ".into(), "".into()]))
            .expect("build hidden psd doc");
    assert_eq!(hidden_doc.layers[0].name, "h_vis_false");
    assert_eq!(hidden_doc.layers[1].name, "h_opacity_zero");
    let hidden_bytes = export_psd_bytes(&hidden_doc).expect("export hidden psd");
    let hidden_meta = verify_psd_binary_strict(&hidden_bytes, 17, 13);
    assert_eq!(hidden_meta[0].flags & 0x02, 0x02);
    assert_eq!(hidden_meta[1].flags & 0x02, 0x00);
    assert_eq!(hidden_meta[1].opacity, 0);
    for px in hidden_doc.flattened_rgba8.as_chunks::<4>().0 {
        assert_eq!(
            px,
            &[0x20, 0x40, 0x60, 255],
            "非表示/不透明度0からの漏出なし"
        );
    }

    // 対照群: 同構成を可視・opacity=1.0 にすると背景から変化すること
    let mut visible_req = hidden_req.clone();
    visible_req.layers[0].base.visible = true;
    let visible_doc =
        build_retouch_psd_document(&visible_req, &[None, None], None).expect("visible control");
    assert_ne!(
        visible_doc.flattened_rgba8, hidden_doc.flattened_rgba8,
        "可視対照群では背景色から明確に変化すべき"
    );

    // 3. 全18種ブレンドモード + 多様なレイヤー名 (export_psd_bytes 直接 & import_psd 往復)
    let names = [
        "",
        "A",
        "背景写真レイヤー",
        "🎨仕上げ✨🚀",
        &"x".repeat(251),
        &"y".repeat(252),
        &"z".repeat(260),
        &"あ".repeat(100),
        &"🎉".repeat(70),
        "Normal_10",
        "Multiply_11",
        "Screen_12",
        "Overlay_13",
        "Darken_14",
        "Lighten_15",
        "Hue_16",
        "Saturation_17",
        "Luminosity_18",
    ];
    let mut layers_18 = Vec::with_capacity(18);
    for (idx, &(rmode, _, _)) in modes.iter().enumerate() {
        layers_18.push(PsdExportLayer {
            name: names[idx].to_string(),
            top: 0,
            left: 0,
            width: 17,
            height: 13,
            opacity: ((idx * 14) as u8).max(1),
            blend_mode: rmode,
            visible: idx % 3 != 0,
            rgba8: RgbaImage::from_pixel(17, 13, Rgba([100, 140, 200, 220])).into_raw(),
        });
    }
    let doc_18 = PsdExportDocument {
        width: 17,
        height: 13,
        layers: layers_18,
        flattened_rgba8: vec![90u8; 17 * 13 * 4],
    };
    let bytes_18 = export_psd_bytes(&doc_18).expect("18-layer PSD export");
    let metas_18 = verify_psd_binary_strict(&bytes_18, 17, 13);
    assert_eq!(metas_18.len(), 18);
    let parsed_18 = Psd::from_bytes(&bytes_18).expect("18-layer PSD parse");
    assert_eq!(parsed_18.depth(), PsdDepth::Eight);
    assert_eq!(parsed_18.color_mode(), ColorMode::Rgb);
    assert_eq!(parsed_18.layers().len(), 18);

    // `psd.layers()` は top-to-bottom 順なので rev() でファイル内 bottom-to-top 順と比較
    for (idx, (p_layer, meta)) in parsed_18
        .layers()
        .iter()
        .rev()
        .zip(metas_18.iter())
        .enumerate()
    {
        assert_eq!(meta.name, names[idx], "luni name idx={idx}");
        assert_eq!(p_layer.name(), names[idx], "psd crate name idx={idx}");
        assert_eq!(
            meta.blend_key,
            *psd_blend_mode_key(modes[idx].0),
            "4CC blend key idx={idx}"
        );
        let expected_opacity = ((idx * 14) as u8).max(1);
        assert_eq!(meta.opacity, expected_opacity, "opacity idx={idx}");
        let expected_hidden = if idx % 3 != 0 { 0x00 } else { 0x02 };
        assert_eq!(meta.flags & 0x02, expected_hidden, "flag idx={idx}");
    }

    // import_psd 往復確認（空名は {stem} Layer N へフォールバック）
    let ws = TempDir::new("s6_import");
    let psd_path = ws.path("all_18_modes.psd");
    fs::write(&psd_path, &bytes_18).expect("write psd");
    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "All 18 Modes".to_string(),
            CanvasSpec {
                width: 17,
                height: 13,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .expect("project");
    let imported = app
        .import_psd(
            &created.document.id,
            psd_path.to_str().expect("utf8"),
            "test",
        )
        .expect("import_psd");
    assert_eq!(imported.document.layers.len(), 18);
    for (idx, (layer, &(_, _, exp_mode))) in imported
        .document
        .layers
        .iter()
        .zip(modes.iter())
        .enumerate()
    {
        let expected_opacity = f64::from(((idx * 14) as u8).max(1)) / 255.0;
        assert_eq!(layer.blend_mode, exp_mode, "blend mode idx={idx}");
        assert_eq!(layer.visible, idx % 3 != 0, "visible idx={idx}");
        assert!(
            (layer.opacity - expected_opacity).abs() < 1e-6,
            "reimported opacity idx={idx}: expected={expected_opacity}, actual={}",
            layer.opacity
        );
        if idx == 0 {
            assert_eq!(layer.name, "all_18_modes Layer 1");
        } else {
            assert_eq!(layer.name, names[idx], "reimported unicode name idx={idx}");
        }
    }
}
