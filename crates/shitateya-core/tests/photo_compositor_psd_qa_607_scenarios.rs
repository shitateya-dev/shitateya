//! 利用者シナリオ: Photo の複合マスク復元・透過縁品質・選択範囲遵守・多層作品書き出しと PSD 整合（Issue #607）
//!
//! 正本: docs/system/scenarios/photo-compositor-psd-qa-607.md

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use psd::{ColorMode, Psd, PsdDepth};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, BrushStrokeMode, CanvasSpec, ColorAdjustment, CropRect, HslAdjustment,
    HslBandAdjustment, LayerBrushStroke, LayerEffectEntry, LayerEffectKind, LayerKind,
    LayerTransform, LevelsAdjustment, ShapeKind, ShapeLayerSpec, TextAlign, TextLayerSpec,
};
use shitateya_core::features::render::domain::color_space::{linear_to_srgb_u8, srgb_u8_to_linear};
use shitateya_core::features::render::domain::{
    build_retouch_psd_document, composite_retouch_scene, composite_scene, export_psd_bytes,
    AlphaMaskSpec, BrushPoint, BrushStrokeSpec, BrushTarget, ColorGradePreset, CurvePoint,
    DecodedLayerImage, ImageExportFormat, LayerEffectSpec, LayerTransformSpec, LinearCanvas,
    ProLayerSpec, PsdExportDocument, PsdExportLayer, RenderAdjustment, RenderBlendMode,
    RenderLayerSpec, RenderRequest, RetouchLayerSpec, RetouchRenderRequest, SelectionSpec,
    ToneCurveSpec,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photo_qa_607_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp dir should be created");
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

fn save_png(path: &Path, img: &RgbaImage) {
    img.save_with_format(path, ImageFormat::Png)
        .expect("fixture PNG should save");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("PNG should decode")
        .to_rgba8()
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

fn rec601_luma(px: [u8; 4]) -> f64 {
    0.3 * f64::from(px[0]) + 0.59 * f64::from(px[1]) + 0.11 * f64::from(px[2])
}

fn rgb_mae_psnr(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut abs_sum = 0.0_f64;
    let mut sq_sum = 0.0_f64;
    let count = f64::from(a.width() * a.height() * 3);
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = (f64::from(pa.0[c]) - f64::from(pb.0[c])).abs();
            abs_sum += d;
            sq_sum += d * d;
        }
    }
    let mae = abs_sum / count;
    let mse = sq_sum / count;
    let psnr = if mse <= 1e-12 {
        99.9
    } else {
        10.0 * ((255.0_f64 * 255.0) / mse).log10()
    };
    (mae, psnr)
}

fn bright_lift_curve() -> ToneCurveSpec {
    ToneCurveSpec {
        rgb: vec![
            CurvePoint::new(0.0, 0.28),
            CurvePoint::new(0.5, 0.78),
            CurvePoint::new(1.0, 1.0),
        ],
        ..ToneCurveSpec::default()
    }
}

/// Strict independent Adobe PSD Version 1 binary inspector checking every section length,
/// padding alignment, layer bounds, channel lengths, 4CC blend keys, opacity, clipping,
/// visibility flags, Pascal + `luni` UTF-16BE layer names, Section 4b planar ARGB pixels,
/// and exact EOF consumption.
#[derive(Debug)]
struct RawParsedPsdLayer {
    name: String,
    top: i32,
    left: i32,
    width: u32,
    height: u32,
    blend_key: [u8; 4],
    opacity: u8,
    clipping: u8,
    flags: u8,
    rgba8: Vec<u8>,
}

#[derive(Debug)]
struct RawParsedPsd {
    width: u32,
    height: u32,
    layers: Vec<RawParsedPsdLayer>, // bottom-to-top file order
    flattened_rgba8: Vec<u8>,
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

fn parse_psd_strict(bytes: &[u8]) -> RawParsedPsd {
    let mut pos = 0usize;

    // 1. File Header Section (26 bytes)
    assert_eq!(&bytes[pos..pos + 4], b"8BPS", "header signature");
    pos += 4;
    assert_eq!(read_u16_be(bytes, &mut pos), 1, "PSD version 1");
    assert_eq!(&bytes[pos..pos + 6], &[0u8; 6], "reserved zeros");
    pos += 6;
    assert_eq!(read_u16_be(bytes, &mut pos), 4, "RGBA 4 channels");
    let height = read_u32_be(bytes, &mut pos);
    let width = read_u32_be(bytes, &mut pos);
    assert_eq!(read_u16_be(bytes, &mut pos), 8, "8-bit depth");
    assert_eq!(read_u16_be(bytes, &mut pos), 3, "RGB color mode");
    assert_eq!(pos, 26, "header size must be exactly 26 bytes");

    // 2. Color Mode Data Section
    let color_mode_len = read_u32_be(bytes, &mut pos) as usize;
    assert_eq!(color_mode_len, 0, "RGB color mode data length must be 0");
    pos += color_mode_len;

    // 3. Image Resources Section
    let image_resources_len = read_u32_be(bytes, &mut pos) as usize;
    let res_end = pos + image_resources_len;
    assert_eq!(image_resources_len, 28, "ResolutionInfo block length");
    assert_eq!(&bytes[pos..pos + 4], b"8BIM");
    pos += 4;
    assert_eq!(read_i16_be(bytes, &mut pos), 1005, "ResolutionInfo ID 1005");
    assert_eq!(&bytes[pos..pos + 2], &[0, 0], "empty Pascal resource name");
    pos += 2;
    assert_eq!(read_u32_be(bytes, &mut pos), 16, "ResolutionInfo payload");
    let h_res = read_u32_be(bytes, &mut pos);
    assert_eq!(h_res, 72 << 16, "72 PPI horizontal");
    pos += 4; // units
    let v_res = read_u32_be(bytes, &mut pos);
    assert_eq!(v_res, 72 << 16, "72 PPI vertical");
    pos += 4; // units
    assert_eq!(pos, res_end, "image resources section exact length");

    // 4. Layer and Mask Information Section
    let section_len = read_u32_be(bytes, &mut pos) as usize;
    let section_end = pos + section_len;
    let mut layers = Vec::new();

    if section_len > 0 {
        let layer_info_len = read_u32_be(bytes, &mut pos) as usize;
        assert_eq!(layer_info_len % 2, 0, "layer info length must be even");
        let layer_info_end = pos + layer_info_len;

        let signed_count = read_i16_be(bytes, &mut pos);
        assert!(
            signed_count < 0,
            "negative layer count signals merged alpha"
        );
        let layer_count = usize::from(signed_count.unsigned_abs());

        struct RecordMeta {
            name: String,
            top: i32,
            left: i32,
            width: u32,
            height: u32,
            blend_key: [u8; 4],
            opacity: u8,
            clipping: u8,
            flags: u8,
            chan_ids: Vec<(i16, u32)>,
        }
        let mut metas = Vec::with_capacity(layer_count);

        for _ in 0..layer_count {
            let top = read_i32_be(bytes, &mut pos);
            let left = read_i32_be(bytes, &mut pos);
            let bottom = read_i32_be(bytes, &mut pos);
            let right = read_i32_be(bytes, &mut pos);
            let lw = u32::try_from(right - left).expect("positive width");
            let lh = u32::try_from(bottom - top).expect("positive height");
            let ch_count = usize::from(read_u16_be(bytes, &mut pos));
            assert_eq!(ch_count, 4, "RGBA layer record channel count");
            let mut chan_ids = Vec::with_capacity(ch_count);
            for _ in 0..ch_count {
                let cid = read_i16_be(bytes, &mut pos);
                let clen = read_u32_be(bytes, &mut pos);
                assert_eq!(
                    clen as usize,
                    2 + (lw as usize) * (lh as usize),
                    "channel length matches raw plane"
                );
                chan_ids.push((cid, clen));
            }
            assert_eq!(
                chan_ids.iter().map(|c| c.0).collect::<Vec<_>>(),
                vec![-1, 0, 1, 2],
                "layer channel order must be A, R, G, B"
            );
            assert_eq!(&bytes[pos..pos + 4], b"8BIM", "blend signature");
            pos += 4;
            let blend_key: [u8; 4] = bytes[pos..pos + 4].try_into().expect("4CC key");
            pos += 4;
            let opacity = bytes[pos];
            let clipping = bytes[pos + 1];
            let flags = bytes[pos + 2];
            assert_eq!(bytes[pos + 3], 0, "filler byte");
            pos += 4;

            let extra_len = read_u32_be(bytes, &mut pos) as usize;
            let extra_end = pos + extra_len;
            let mask_len = read_u32_be(bytes, &mut pos) as usize;
            assert_eq!(mask_len, 0);
            pos += mask_len;
            let ranges_len = read_u32_be(bytes, &mut pos) as usize;
            assert_eq!(ranges_len, 0);
            pos += ranges_len;

            let pascal_start = pos;
            let pascal_len = usize::from(bytes[pos]);
            let pascal_padded = (1 + pascal_len + 3) & !3;
            assert_eq!(pascal_padded % 4, 0, "Pascal string 4-byte aligned");
            pos = pascal_start + pascal_padded;

            assert_eq!(&bytes[pos..pos + 4], b"8BIM", "luni tag sig");
            pos += 4;
            assert_eq!(&bytes[pos..pos + 4], b"luni", "luni tag key");
            pos += 4;
            let luni_len = read_u32_be(bytes, &mut pos) as usize;
            assert_eq!(luni_len % 4, 0, "luni block length 4-byte aligned");
            let luni_end = pos + luni_len;
            let utf16_units = read_u32_be(bytes, &mut pos) as usize;
            let mut u16_buf = Vec::with_capacity(utf16_units);
            for _ in 0..utf16_units {
                u16_buf.push(read_u16_be(bytes, &mut pos));
            }
            let name = String::from_utf16(&u16_buf).expect("valid UTF-16BE in luni");
            assert!(pos <= luni_end, "luni units fit in declared padded block");
            pos = luni_end;
            assert_eq!(pos, extra_end, "extra data exact length");

            metas.push(RecordMeta {
                name,
                top,
                left,
                width: lw,
                height: lh,
                blend_key,
                opacity,
                clipping,
                flags,
                chan_ids,
            });
        }

        // Section 4b: planar uncompressed A, R, G, B per layer
        for meta in metas {
            let pcount = (meta.width as usize) * (meta.height as usize);
            let mut planes: Vec<&[u8]> = Vec::with_capacity(4);
            for (_cid, clen) in &meta.chan_ids {
                let comp = read_u16_be(bytes, &mut pos);
                assert_eq!(comp, 0, "raw compression");
                assert_eq!(*clen as usize, 2 + pcount);
                planes.push(&bytes[pos..pos + pcount]);
                pos += pcount;
            }
            let mut rgba8 = Vec::with_capacity(pcount * 4);
            for (((&r, &g), &b), &a) in planes[1]
                .iter()
                .zip(planes[2])
                .zip(planes[3])
                .zip(planes[0])
            {
                rgba8.extend_from_slice(&[r, g, b, a]);
            }
            layers.push(RawParsedPsdLayer {
                name: meta.name,
                top: meta.top,
                left: meta.left,
                width: meta.width,
                height: meta.height,
                blend_key: meta.blend_key,
                opacity: meta.opacity,
                clipping: meta.clipping,
                flags: meta.flags,
                rgba8,
            });
        }

        if !(pos - (layer_info_end - layer_info_len)).is_multiple_of(2) {
            assert_eq!(bytes[pos], 0, "odd layer info pad byte");
            pos += 1;
        }
        assert_eq!(pos, layer_info_end, "layer info exact length");
        assert_eq!(
            read_u32_be(bytes, &mut pos),
            0,
            "global layer mask length 0"
        );
    }
    assert_eq!(pos, section_end, "layer and mask section exact length");

    // 5. Image Data Section (merged composite RGBA planar raw)
    assert_eq!(read_u16_be(bytes, &mut pos), 0, "merged raw compression");
    let canvas_pixels = (width as usize) * (height as usize);
    let red = &bytes[pos..pos + canvas_pixels];
    pos += canvas_pixels;
    let green = &bytes[pos..pos + canvas_pixels];
    pos += canvas_pixels;
    let blue = &bytes[pos..pos + canvas_pixels];
    pos += canvas_pixels;
    let alpha = &bytes[pos..pos + canvas_pixels];
    pos += canvas_pixels;
    assert_eq!(
        pos,
        bytes.len(),
        "PSD parser must reach exact EOF with 0 trailing bytes"
    );

    let mut flattened_rgba8 = Vec::with_capacity(canvas_pixels * 4);
    for i in 0..canvas_pixels {
        flattened_rgba8.push(red[i]);
        flattened_rgba8.push(green[i]);
        flattened_rgba8.push(blue[i]);
        flattened_rgba8.push(alpha[i]);
    }

    RawParsedPsd {
        width,
        height,
        layers,
        flattened_rgba8,
    }
}

/// S1: Effect-stack `MaskReveal` restores previously hidden mask regions on BOTH normal
/// and adjustment layers, preserves originally transparent pixels (`a == 0`), respects
/// `Paint` + `DropShadow` ordering, and strictly obeys `spec.selection`.
#[test]
fn s1_effect_stack_mask_reveal_and_selection_scoping_on_normal_and_adjustment_layers() {
    let (w, h) = (96u32, 64u32);

    // 1. Normal layer: opaque orange left/center (x < 76), originally transparent garbage RGB right (x >= 76)
    let mut top_rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let px = if x < 76 {
                [235, 115, 35, 255]
            } else {
                [0, 255, 0, 0]
            };
            top_rgba[idx..idx + 4].copy_from_slice(&px);
        }
    }
    let top_img = DecodedLayerImage {
        width: w,
        height: h,
        rgba8: top_rgba,
    };
    let bottom_img = DecodedLayerImage {
        width: w,
        height: h,
        rgba8: RgbaImage::from_pixel(w, h, Rgba([25, 90, 215, 255])).into_raw(),
    };

    // Selection covers x in [24, 96) so x < 24 is outside selection.
    // Pre-mask LEFT region via AlphaMask (rect x in [0.10, 0.99] hides x < ~10) AND base MaskHide inside selection,
    // wait: use AlphaMask hiding x < 20 (outside selection) + x in [20, 76) opaque!
    // Even simpler: AlphaMask hides y < 16 AND x < 24? Let's use Rect x=0.25..1.0 so x in [0, 24) is pre-masked outside selection.
    let mut normal_top = retouch_layer("top_orange", "normal", 1.0, true)
        .with_selection(SelectionSpec::rectangle(24.0, 0.0, 72.0, 64.0, 0.0))
        .with_brush_strokes(vec![BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(36.0, 32.0), BrushPoint::new(60.0, 32.0)],
            radius_px: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.2,
            selection: None,
        }]);
    // Effect-stack MaskReveal crosses:
    // - x=12 (outside selection, pre-masked by AlphaMask -> MUST stay blue!)
    // - x=58 (inside selection, hidden by base MaskHide -> MUST restore to orange!)
    // - x=84 (inside selection, originally a=0 garbage green -> MUST stay blue / alpha=0!)
    normal_top
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(58.0, 32.0), BrushPoint::new(84.0, 32.0)],
            radius_px: 10.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    // Separate Paint stroke crossing x=12 (outside selection -> MUST NOT paint green!)
    // and x=40,y=10 (inside selection -> MUST paint green!).
    normal_top
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::Paint,
            points: vec![BrushPoint::new(10.0, 10.0), BrushPoint::new(44.0, 10.0)],
            radius_px: 5.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#22c55e".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    // DropShadow AFTER mask ops must still run without erasing reveal or paint.
    normal_top.base.effects.push(LayerEffectSpec::DropShadow {
        offset_x: 0.0,
        offset_y: 4.0,
        blur_radius: 2.0,
        color_hex: "#000000".to_string(),
        opacity: 0.5,
    });

    let normal_req = RetouchRenderRequest {
        project_id: "s1_normal".to_string(),
        revision: 1,
        width: w,
        height: h,
        background_hex: "#000000".to_string(),
        layers: vec![retouch_layer("bg", "normal", 1.0, true), normal_top],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let normal_out = composite_retouch_scene(
        &normal_req,
        &[Some(bottom_img.clone()), Some(top_img.clone())],
    )
    .expect("S1 normal layer composites");

    // 1a. Hidden-only region (x=36, y=32) stays transparent -> blue background visible
    let hidden_px = normal_out.sample_srgb_pixel(36, 32).expect("px");
    assert!(
        hidden_px[2] > 180 && hidden_px[0] < 50,
        "MaskHide-only pixel must stay blue: {hidden_px:?}"
    );
    // 1b. Effect-stack MaskReveal inside selection (x=58, y=32) MUST restore original orange!
    let revealed_px = normal_out.sample_srgb_pixel(58, 32).expect("px");
    assert_eq!(
        revealed_px,
        [235, 115, 35, 255],
        "Effect-stack MaskReveal must restore base MaskHide area to exact orange"
    );
    // 1c. Originally transparent garbage-RGB area (x=84, y=32) MUST remain transparent (blue bg, never green/black!)
    let orig_transparent_px = normal_out.sample_srgb_pixel(84, 32).expect("px");
    assert!(
        orig_transparent_px[2] > 150 && orig_transparent_px[1] < 120,
        "MaskReveal must NEVER resurrect originally transparent pixels: {orig_transparent_px:?}"
    );
    // 1d. Outside selection (x=12, y=10), effect-stack Paint MUST NOT leak outside selection!
    let out_sel_paint_px = normal_out.sample_srgb_pixel(12, 10).expect("px");
    assert_eq!(
        out_sel_paint_px,
        [235, 115, 35, 255],
        "Effect-stack Paint must obey spec.selection and leave outside pixels untouched"
    );
    // 1e. Inside selection (x=40, y=10), effect-stack Paint MUST deposit emerald green!
    let in_sel_paint_px = normal_out.sample_srgb_pixel(40, 10).expect("px");
    assert!(
        in_sel_paint_px[1] > 180 && in_sel_paint_px[0] < 60,
        "Effect-stack Paint inside selection must draw green: {in_sel_paint_px:?}"
    );

    // 1f. Effect-stack MaskHide crossing outside selection (x=10..34 crosses boundary x=24 -> x=12 MUST stay orange!)
    //     + overlapping MaskHide -> Paint -> MaskReveal (exercises `cov[i] < 1.0` path)
    //     + DropShadow flush check (verify shadow pixel exists AND post-DropShadow MaskReveal cannot undo old mask).
    let mut mixed_layer = retouch_layer("mixed_mask_paint_shadow", "normal", 1.0, true)
        .with_selection(SelectionSpec::rectangle(24.0, 0.0, 72.0, 64.0, 0.0))
        .with_brush_strokes(vec![BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(40.0, 32.0), BrushPoint::new(62.0, 32.0)],
            radius_px: 10.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.2,
            selection: None,
        }]);
    // Effect-stack MaskHide crosses selection boundary x=24
    mixed_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(10.0, 14.0), BrushPoint::new(34.0, 14.0)],
            radius_px: 6.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    // Overlapping Paint right on top of the hidden spot (x=40, y=32) while `cov[i] < 1.0`
    mixed_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::Paint,
            points: vec![BrushPoint::new(40.0, 32.0)],
            radius_px: 4.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#22c55e".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    // Reveal the adjacent hidden region (x=54, y=32) after overlapping Paint
    mixed_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(54.0, 32.0)],
            radius_px: 6.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    // MaskHide at (x=32, y=50) right before DropShadow, then DropShadow (flushes mask phase),
    // then post-DropShadow MaskReveal at (x=32, y=50) which MUST NOT resurrect the flushed pre-shadow mask.
    mixed_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(32.0, 50.0)],
            radius_px: 6.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    mixed_layer.base.effects.push(LayerEffectSpec::DropShadow {
        offset_x: 6.0,
        offset_y: 0.0,
        blur_radius: 0.0,
        color_hex: "#000000".to_string(),
        opacity: 1.0,
    });
    mixed_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(32.0, 50.0)],
            radius_px: 6.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    let mixed_out = composite_retouch_scene(
        &RetouchRenderRequest {
            project_id: "s1_mixed".to_string(),
            revision: 3,
            width: w,
            height: h,
            background_hex: "#000000".to_string(),
            layers: vec![retouch_layer("bg", "normal", 1.0, true), mixed_layer],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        },
        &[Some(bottom_img.clone()), Some(top_img.clone())],
    )
    .expect("S1 mixed mask+paint+shadow composites");
    // Outside selection (x=12, y=14), effect-stack MaskHide MUST stay orange!
    assert_eq!(
        mixed_out.sample_srgb_pixel(12, 14).expect("px"),
        [235, 115, 35, 255],
        "Effect-stack MaskHide must obey spec.selection outside selection"
    );
    // Inside selection (x=32, y=14), effect-stack MaskHide hides orange -> blue shows!
    assert_eq!(
        mixed_out.sample_srgb_pixel(32, 14).expect("px"),
        [25, 90, 215, 255],
        "Effect-stack MaskHide must hide orange inside selection"
    );
    // Overlapping Paint over hidden spot (x=40, y=32) remains vivid green!
    let overlap_paint_px = mixed_out.sample_srgb_pixel(40, 32).expect("px");
    assert!(
        overlap_paint_px[1] > 180 && overlap_paint_px[0] < 60,
        "Paint overlapping MaskHide must stay visible: {overlap_paint_px:?}"
    );
    // Adjacent revealed spot (x=54, y=32) restores to exact orange!
    assert_eq!(
        mixed_out.sample_srgb_pixel(54, 32).expect("px"),
        [235, 115, 35, 255],
        "MaskReveal adjacent to overlapping Paint must restore orange"
    );
    // Post-DropShadow MaskReveal MUST NOT resurrect the pre-DropShadow flushed hole (x=32, y=50 stays shadowed/darkened blue, NOT orange!)
    let flushed_px = mixed_out.sample_srgb_pixel(32, 50).expect("px");
    assert!(
        flushed_px[0] < 80,
        "DropShadow must flush mask phase so subsequent MaskReveal cannot resurrect pre-shadow orange: {flushed_px:?}"
    );
    // DropShadow cast rightward into originally transparent right edge (x=79, y=32) must darken blue background!
    let shadow_px = mixed_out.sample_srgb_pixel(79, 32).expect("px");
    assert!(
        shadow_px[2] < 80,
        "DropShadow must cast opaque shadow pixel into transparent right zone: {shadow_px:?}"
    );

    // 1g. Feathered selection modulation check on normal-layer MaskReveal (non-vacuous: 0 < sel < 1!)
    let mut feathered_layer = retouch_layer("feathered_reveal", "normal", 1.0, true)
        .with_selection(SelectionSpec::rectangle(28.0, 0.0, 40.0, 64.0, 12.0))
        .with_brush_strokes(vec![BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(10.0, 32.0), BrushPoint::new(50.0, 32.0)],
            radius_px: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.2,
            selection: None,
        }]);
    feathered_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(12.0, 32.0), BrushPoint::new(48.0, 32.0)],
            radius_px: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    let feathered_out = composite_retouch_scene(
        &RetouchRenderRequest {
            project_id: "s1_feathered".to_string(),
            revision: 4,
            width: w,
            height: h,
            background_hex: "#000000".to_string(),
            layers: vec![retouch_layer("bg", "normal", 1.0, true), feathered_layer],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        },
        &[Some(bottom_img), Some(top_img)],
    )
    .expect("S1 feathered reveal composites");
    // Outside feather (x=12): untouched orange because MaskHide was also clipped by selection
    // Inside feather edge (x=28): partial sel (~0.5) => MaskHide drops cov to ~0.5, MaskReveal lifts to ~0.75 (blended orange+blue!)
    // Inside core (x=44): full sel (1.0) => restored to full orange!
    assert_eq!(
        feathered_out.sample_srgb_pixel(12, 32).expect("px"),
        [235, 115, 35, 255]
    );
    let feather_mid = feathered_out.sample_srgb_pixel(28, 32).expect("px");
    assert!(
        feather_mid[0] > 170 && feather_mid[0] < 230 && feather_mid[2] > 70,
        "Feathered selection edge (28, 32) must smoothly modulate MaskHide+MaskReveal: {feather_mid:?}"
    );
    assert_eq!(
        feathered_out.sample_srgb_pixel(44, 32).expect("px"),
        [235, 115, 35, 255]
    );

    // 2. Adjustment layer Case A: base MaskHide -> effect-stack MaskReveal restores +1.5 EV exposure!
    let bg_teal = DecodedLayerImage {
        width: w,
        height: h,
        rgba8: RgbaImage::from_pixel(w, h, Rgba([40, 100, 120, 255])).into_raw(),
    };
    let mut adj_case_a = retouch_layer("adj_a", "normal", 1.0, true)
        .as_adjustment()
        .with_brush_strokes(vec![BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(20.0, 32.0), BrushPoint::new(60.0, 32.0)],
            radius_px: 14.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.2,
            selection: None,
        }]);
    adj_case_a.base.adjustment.exposure = 1.5;
    adj_case_a
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(56.0, 32.0)],
            radius_px: 10.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    let adj_a_out = composite_retouch_scene(
        &RetouchRenderRequest {
            project_id: "s1_adj_a".to_string(),
            revision: 1,
            width: w,
            height: h,
            background_hex: "#000000".to_string(),
            layers: vec![retouch_layer("bg", "normal", 1.0, true), adj_case_a],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        },
        &[Some(bg_teal.clone()), None],
    )
    .expect("S1 adj case A composites");
    let bg_luma = rec601_luma([40, 100, 120, 255]);
    assert_eq!(
        adj_a_out.sample_srgb_pixel(20, 32).expect("px"),
        [40, 100, 120, 255],
        "Adjustment MaskHide-only region must match unadjusted background"
    );
    let adj_a_revealed = adj_a_out.sample_srgb_pixel(56, 32).expect("px");
    assert!(
        rec601_luma(adj_a_revealed) - bg_luma >= 40.0,
        "Adjustment effect-stack MaskReveal must restore exposure lift (diff >= 40): bg={bg_luma:.1}, actual={adj_a_revealed:?}"
    );

    // 3. Adjustment layer Case B: AlphaMask (right half only) + selection (left/center x<56)
    //    + effect-stack MaskReveal crossing x=16 (in selection, AlphaMask hidden -> RESTORE!)
    //    and x=40 (in selection, unrevealed AlphaMask -> stay hidden!)
    //    and vertical stroke crossing y=10 (outside selection x=16,y=54? No, selection covers x in [0, 56), y in [0, 32)).
    let mut adj_case_b = retouch_layer("adj_b", "normal", 1.0, true)
        .as_adjustment()
        .with_selection(SelectionSpec::rectangle(0.0, 0.0, 56.0, 32.0, 0.0));
    adj_case_b.base.adjustment.exposure = 1.5;
    adj_case_b
        .base
        .effects
        .push(LayerEffectSpec::AlphaMask(AlphaMaskSpec::Rect {
            x: 0.65,
            y: 0.0,
            width: 0.35,
            height: 1.0,
            feather: 0.0,
            invert: false,
        }));
    adj_case_b
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(16.0, 16.0), BrushPoint::new(16.0, 52.0)],
            radius_px: 8.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.2,
            selection: None,
        }));
    let adj_b_req = RetouchRenderRequest {
        project_id: "s1_adj_b".to_string(),
        revision: 1,
        width: w,
        height: h,
        background_hex: "#000000".to_string(),
        layers: vec![retouch_layer("bg", "normal", 1.0, true), adj_case_b],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let adj_b_out = composite_retouch_scene(&adj_b_req, &[Some(bg_teal.clone()), None])
        .expect("S1 adj case B composites");
    let adj_b_in_sel_revealed = adj_b_out.sample_srgb_pixel(16, 16).expect("px");
    assert!(
        rec601_luma(adj_b_in_sel_revealed) - bg_luma >= 40.0,
        "Adjustment AlphaMask + in-selection MaskReveal must directly lift mask: {adj_b_in_sel_revealed:?}"
    );
    assert_eq!(
        adj_b_out.sample_srgb_pixel(40, 16).expect("px"),
        [40, 100, 120, 255],
        "Unrevealed AlphaMask area inside selection must stay unadjusted"
    );
    assert_eq!(
        adj_b_out.sample_srgb_pixel(16, 52).expect("px"),
        [40, 100, 120, 255],
        "Adjustment effect-stack MaskReveal MUST obey spec.selection and stay hidden outside selection"
    );
    // Non-vacuous check: verify the adjustment layer's own mask alpha baked into PSD stays 0 outside selection!
    let adj_b_psd = build_retouch_psd_document(&adj_b_req, &[Some(bg_teal), None], None)
        .expect("S1 adj case B psd doc");
    let adj_layer_rgba = &adj_b_psd.layers[1].rgba8;
    let out_sel_alpha = adj_layer_rgba[((52 * w + 16) * 4 + 3) as usize];
    let in_sel_alpha = adj_layer_rgba[((16 * w + 16) * 4 + 3) as usize];
    assert_eq!(
        out_sel_alpha, 0,
        "Adjustment layer mask alpha outside selection (16, 52) MUST remain 0"
    );
    assert_eq!(
        in_sel_alpha, 255,
        "Adjustment layer mask alpha inside selection (16, 16) MUST be restored to 255"
    );
}

/// S2: Alpha-weighted unsharp mask (binary + semi-transparent edges), `apply_vignette`
/// transparent pixel RGB preservation, preset border parity, and premultiplied `fit_to_canvas`
/// (upscale AND shrink with transparent black & garbage green).
#[test]
fn s2_transparent_edges_sharpness_vignette_and_fit_to_canvas_premultiplied() {
    // 1. Binary alpha + garbage transparent RGB (green & black)
    let (w, h) = (32u32, 16u32);
    for garbage in [[0u8, 0, 0, 0], [0u8, 255, 0, 0]] {
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                let px = if x < 16 { [180, 60, 60, 255] } else { garbage };
                rgba[idx..idx + 4].copy_from_slice(&px);
            }
        }
        let img = DecodedLayerImage {
            width: w,
            height: h,
            rgba8: rgba,
        };
        let mut canvas = LinearCanvas::from_decoded(&img).expect("canvas");
        canvas.apply_adjustment(&RenderAdjustment {
            sharpness: 1.0,
            ..RenderAdjustment::default()
        });
        let border_px = canvas.sample_srgb_pixel(15, 8).expect("border");
        let interior_px = canvas.sample_srgb_pixel(4, 8).expect("interior");
        assert_eq!(
            border_px, interior_px,
            "Sharpness border adjacent to {garbage:?} must match interior without halo or leak"
        );
        // Transparent pixel RGB must remain untouched
        assert_eq!(
            canvas.sample_srgb_pixel(20, 8).expect("transparent"),
            garbage,
            "Sharpness must not overwrite transparent pixel RGB"
        );
    }

    // 1b. Fully opaque image: alpha-weighted unsharp mask matches unweighted 3x3 Gaussian formula bit-for-bit
    let mut opaque_rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let r = ((x * 7 + y * 3) % 255) as u8;
            let g = ((x * 3 + y * 11) % 255) as u8;
            let b = ((x * 13 + y * 5) % 255) as u8;
            opaque_rgba[idx..idx + 4].copy_from_slice(&[r, g, b, 255]);
        }
    }
    let mut opaque_canvas = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: w,
        height: h,
        rgba8: opaque_rgba.clone(),
    })
    .expect("opaque canvas");
    opaque_canvas.apply_adjustment(&RenderAdjustment {
        sharpness: 1.0,
        ..RenderAdjustment::default()
    });
    let opaque_lin: Vec<[f32; 3]> = opaque_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&[r, g, b, _]| {
            [
                srgb_u8_to_linear(r),
                srgb_u8_to_linear(g),
                srgb_u8_to_linear(b),
            ]
        })
        .collect();
    for y in 0..h as usize {
        let ym = y.saturating_sub(1);
        let yp = (y + 1).min(h as usize - 1);
        for x in 0..w as usize {
            let xm = x.saturating_sub(1);
            let xp = (x + 1).min(w as usize - 1);
            let c11 = opaque_lin[y * w as usize + x];
            let expected: [u8; 4] = [
                linear_to_srgb_u8(
                    (c11[0]
                        + 1.5
                            * (c11[0]
                                - (opaque_lin[ym * w as usize + xm][0]
                                    + 2.0 * opaque_lin[ym * w as usize + x][0]
                                    + opaque_lin[ym * w as usize + xp][0]
                                    + 2.0 * opaque_lin[y * w as usize + xm][0]
                                    + 4.0 * c11[0]
                                    + 2.0 * opaque_lin[y * w as usize + xp][0]
                                    + opaque_lin[yp * w as usize + xm][0]
                                    + 2.0 * opaque_lin[yp * w as usize + x][0]
                                    + opaque_lin[yp * w as usize + xp][0])
                                    / 16.0))
                        .max(0.0),
                ),
                linear_to_srgb_u8(
                    (c11[1]
                        + 1.5
                            * (c11[1]
                                - (opaque_lin[ym * w as usize + xm][1]
                                    + 2.0 * opaque_lin[ym * w as usize + x][1]
                                    + opaque_lin[ym * w as usize + xp][1]
                                    + 2.0 * opaque_lin[y * w as usize + xm][1]
                                    + 4.0 * c11[1]
                                    + 2.0 * opaque_lin[y * w as usize + xp][1]
                                    + opaque_lin[yp * w as usize + xm][1]
                                    + 2.0 * opaque_lin[yp * w as usize + x][1]
                                    + opaque_lin[yp * w as usize + xp][1])
                                    / 16.0))
                        .max(0.0),
                ),
                linear_to_srgb_u8(
                    (c11[2]
                        + 1.5
                            * (c11[2]
                                - (opaque_lin[ym * w as usize + xm][2]
                                    + 2.0 * opaque_lin[ym * w as usize + x][2]
                                    + opaque_lin[ym * w as usize + xp][2]
                                    + 2.0 * opaque_lin[y * w as usize + xm][2]
                                    + 4.0 * c11[2]
                                    + 2.0 * opaque_lin[y * w as usize + xp][2]
                                    + opaque_lin[yp * w as usize + xm][2]
                                    + 2.0 * opaque_lin[yp * w as usize + x][2]
                                    + opaque_lin[yp * w as usize + xp][2])
                                    / 16.0))
                        .max(0.0),
                ),
                255,
            ];
            assert_eq!(
                opaque_canvas
                    .sample_srgb_pixel(x as u32, y as u32)
                    .expect("opaque px"),
                expected,
                "Fully opaque unsharp mask must stay bit-exact at ({x}, {y})"
            );
        }
    }

    // 2. Semi-transparent edge: same-color semi-transparent + different-color semi-transparent
    let mut semi_rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let px = if x < 14 {
                [220, 60, 60, 255]
            } else if x < 16 {
                [220, 60, 60, 128]
            } else {
                [0, 255, 0, 0]
            };
            semi_rgba[idx..idx + 4].copy_from_slice(&px);
        }
    }
    let mut semi_canvas = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: w,
        height: h,
        rgba8: semi_rgba,
    })
    .expect("semi canvas");
    semi_canvas.apply_adjustment(&RenderAdjustment {
        sharpness: 1.0,
        ..RenderAdjustment::default()
    });
    assert_eq!(
        semi_canvas.sample_srgb_pixel(15, 8).expect("semi border"),
        [220, 60, 60, 128],
        "Same-color semi-transparent edge must not leak transparent green RGB"
    );

    // Different-color semi-transparent neighbor: [220, 60, 60, 255] (x<16) vs [0, 0, 255, 64] (x>=16)
    let mut diff_semi_rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let px = if x < 16 {
                [220, 60, 60, 255]
            } else {
                [0, 0, 255, 64]
            };
            diff_semi_rgba[idx..idx + 4].copy_from_slice(&px);
        }
    }
    let mut diff_semi_canvas = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: w,
        height: h,
        rgba8: diff_semi_rgba,
    })
    .expect("diff semi canvas");
    diff_semi_canvas.apply_adjustment(&RenderAdjustment {
        sharpness: 1.0,
        ..RenderAdjustment::default()
    });
    // Exact alpha-weighted 3x3 Gaussian blur at x=15 (3 columns: 14 opaque, 15 opaque, 16 alpha=64/255):
    let a_l = 1.0_f32;
    let a_r = 64.0_f32 / 255.0;
    let w_sum = 12.0 * a_l + 4.0 * a_r;
    let lr = srgb_u8_to_linear(220);
    let lg = srgb_u8_to_linear(60);
    let lb = srgb_u8_to_linear(60);
    let rr = srgb_u8_to_linear(0);
    let rg = srgb_u8_to_linear(0);
    let rb = srgb_u8_to_linear(255);
    let blur_r = (12.0 * a_l * lr + 4.0 * a_r * rr) / w_sum;
    let blur_g = (12.0 * a_l * lg + 4.0 * a_r * rg) / w_sum;
    let blur_b = (12.0 * a_l * lb + 4.0 * a_r * rb) / w_sum;
    let expected_r = linear_to_srgb_u8((lr + 1.5 * (lr - blur_r)).max(0.0));
    let expected_g = linear_to_srgb_u8((lg + 1.5 * (lg - blur_g)).max(0.0));
    let expected_b = linear_to_srgb_u8((lb + 1.5 * (lb - blur_b)).max(0.0));
    let actual_diff_px = diff_semi_canvas.sample_srgb_pixel(15, 8).expect("px");
    for (c, (act, exp)) in actual_diff_px
        .iter()
        .take(3)
        .zip([expected_r, expected_g, expected_b].iter())
        .enumerate()
    {
        assert!(
            act.abs_diff(*exp) <= 1,
            "channel {c} must match alpha-weighted unsharp mask: actual={actual_diff_px:?}, expected={:?}",
            [expected_r, expected_g, expected_b]
        );
    }

    // 3. Built-in presets (BrightVibrant, Monochrome) compared vs same preset with sharpness=0.0
    //    AND verify apply_vignette preserves transparent garbage RGB.
    let mut preset_rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let px = if x < 16 {
                [180, 60, 60, 255]
            } else {
                [0, 255, 0, 0]
            };
            preset_rgba[idx..idx + 4].copy_from_slice(&px);
        }
    }
    let preset_img = DecodedLayerImage {
        width: w,
        height: h,
        rgba8: preset_rgba,
    };
    for preset in [
        ColorGradePreset::BrightVibrant,
        ColorGradePreset::Monochrome,
    ] {
        let mut with_sharp = LinearCanvas::from_decoded(&preset_img).expect("canvas");
        with_sharp.apply_preset(preset);
        let mut no_sharp_adj = preset.to_adjustment();
        no_sharp_adj.sharpness = 0.0;
        let mut without_sharp = LinearCanvas::from_decoded(&preset_img).expect("canvas");
        without_sharp.apply_adjustment(&no_sharp_adj);

        let b1 = with_sharp.sample_srgb_pixel(15, 8).expect("border");
        let b2 = without_sharp.sample_srgb_pixel(15, 8).expect("border0");
        for c in 0..3 {
            assert!(
                b1[c].abs_diff(b2[c]) <= 1,
                "Preset {preset:?} border must not halo vs sharpness=0.0: with={b1:?}, without={b2:?}"
            );
        }
        assert_eq!(
            with_sharp
                .sample_srgb_pixel(24, 2)
                .expect("corner transparent"),
            [0, 255, 0, 0],
            "Preset {preset:?} (including vignette) must not alter transparent pixel RGB"
        );
    }

    // 4. `fit_to_canvas` / `composite_scene` premultiplied interpolation on upscale AND shrink
    for (src_w, src_h, dst_w, dst_h) in [(32u32, 16u32, 64u32, 32u32), (64, 32, 32, 16)] {
        for garbage in [[0u8, 0, 0, 0], [0u8, 255, 0, 0]] {
            let mut rgba = vec![0u8; (src_w * src_h * 4) as usize];
            for y in 0..src_h {
                for x in 0..src_w {
                    let idx = ((y * src_w + x) * 4) as usize;
                    let px = if x < src_w / 2 - 1 {
                        [255, 255, 255, 255]
                    } else if x < src_w / 2 + 1 {
                        [255, 255, 255, 128]
                    } else {
                        garbage
                    };
                    rgba[idx..idx + 4].copy_from_slice(&px);
                }
            }
            let req = RenderRequest {
                project_id: "s2_fit".to_string(),
                revision: 1,
                width: dst_w,
                height: dst_h,
                background_hex: "#FFFFFF".to_string(),
                layers: vec![RenderLayerSpec {
                    id: "cutout".to_string(),
                    visible: true,
                    opacity: 1.0,
                    blend_mode_key: "normal".to_string(),
                    source_path: None,
                    adjustment: RenderAdjustment::default(),
                }],
                master_adjustment: RenderAdjustment::default(),
                crop: None,
            };
            let out = composite_scene(
                &req,
                &[Some(DecodedLayerImage {
                    width: src_w,
                    height: src_h,
                    rgba8: rgba,
                })],
            )
            .expect("composite_scene fit_to_canvas");
            for x in (dst_w / 2 - 4)..=(dst_w / 2 + 4) {
                let px = out.sample_srgb_pixel(x, dst_h / 2).expect("px");
                assert!(
                    px[0] >= 254 && px[1] >= 254 && px[2] >= 254,
                    "fit_to_canvas {src_w}x{src_h}->{dst_w}x{dst_h} with {garbage:?} must keep white edge >= 254 at x={x}: {px:?}"
                );
            }
        }
    }
}

/// S3: Adjustment layer `ToneCurve` and `GaussianBlur` effects MUST respect `spec.selection`
/// (stripes inside selection get blurred & lifted; stripes outside incl. `x=64` stay identical).
#[test]
fn s3_adjustment_layer_tone_curve_and_blur_effects_respect_selection() {
    let (w, h) = (128u32, 48u32);
    let mut bg = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let px = if x < 64 {
                if (x / 2) % 2 == 0 {
                    Rgba([40, 60, 120, 255])
                } else {
                    Rgba([180, 200, 240, 255])
                }
            } else if (x / 2) % 2 == 0 {
                Rgba([40, 40, 40, 255])
            } else {
                Rgba([220, 220, 220, 255])
            };
            bg.put_pixel(x, y, px);
        }
    }
    let bg_img = DecodedLayerImage {
        width: w,
        height: h,
        rgba8: bg.clone().into_raw(),
    };

    let mut adj = retouch_layer("adj_sel_fx", "normal", 1.0, true)
        .as_adjustment()
        .with_selection(SelectionSpec::rectangle(0.0, 0.0, 64.0, 48.0, 0.0));
    adj.base.adjustment.saturation = -0.5;
    adj.base
        .effects
        .push(LayerEffectSpec::ToneCurve(bright_lift_curve()));
    adj.base
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 3.0 });

    let out = composite_retouch_scene(
        &RetouchRenderRequest {
            project_id: "s3_adj_sel".to_string(),
            revision: 1,
            width: w,
            height: h,
            background_hex: "#000000".to_string(),
            layers: vec![retouch_layer("bg", "normal", 1.0, true), adj],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        },
        &[Some(bg_img), None],
    )
    .expect("S3 adjustment selection effects composite");

    // 1. Inside selection (x in 16..48): lifted luminance AND blurred stripe contrast <= half of original
    let mut orig_luma_sum = 0.0;
    let mut out_luma_sum = 0.0;
    let mut orig_diff_sum = 0.0;
    let mut out_diff_sum = 0.0;
    let mut samples = 0.0;
    for x in 16..46 {
        let o0 = bg.get_pixel(x, 24).0;
        let o1 = bg.get_pixel(x + 2, 24).0;
        let a0 = out.sample_srgb_pixel(x, 24).expect("px");
        let a1 = out.sample_srgb_pixel(x + 2, 24).expect("px");
        orig_luma_sum += rec601_luma(o0);
        out_luma_sum += rec601_luma(a0);
        orig_diff_sum += (rec601_luma(o0) - rec601_luma(o1)).abs();
        out_diff_sum += (rec601_luma(a0) - rec601_luma(a1)).abs();
        samples += 1.0;
    }
    assert!(
        out_luma_sum / samples > orig_luma_sum / samples + 25.0,
        "Selection interior must be lifted by ToneCurve: orig={:.1}, out={:.1}",
        orig_luma_sum / samples,
        out_luma_sum / samples
    );
    assert!(
        out_diff_sum <= orig_diff_sum * 0.5,
        "Selection interior stripes must be smoothed by GaussianBlur (<=50% contrast): orig={orig_diff_sum:.1}, out={out_diff_sum:.1}"
    );

    // 2. Outside selection (x in 64..128, including exact boundary x=64): untouched!
    for y in 0..h {
        for x in 64..w {
            let actual = out.sample_srgb_pixel(x, y).expect("px");
            let expected = bg.get_pixel(x, y).0;
            assert_eq!(
                actual, expected,
                "Outside selection ({x}, {y}) must stay identical to background"
            );
        }
    }
}

/// S4: Full Photoshop-grade multi-layer odd-dimension (`63x47`) project combining masks,
/// blend modes, opacity, drop shadow, stroke, adjustment layer, Japanese text, shape,
/// hidden long Unicode+emoji layer, crop, PNG/JPEG/WebP/PSD export, strict binary PSD
/// audit, sub-rect non-zero offset PSD, all 18 blend modes roundtrip, and `.sht` reload determinism.
#[test]
fn s4_multilayer_photo_export_parity_strict_psd_and_sht_reload_determinism() {
    let ws = TempDir::new("s4_multilayer");
    let app = ShitateyaApp::with_in_memory_presets();
    let (w, h) = (63u32, 47u32);

    let bg_path = ws.path("bg_odd.png");
    let mut bg_img = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            bg_img.put_pixel(
                x,
                y,
                Rgba([35 + (x as u8 * 2), 65 + (y as u8 * 2), 165, 255]),
            );
        }
    }
    save_png(&bg_path, &bg_img);

    let mul_path = ws.path("mul_overlay.png");
    save_png(
        &mul_path,
        &RgbaImage::from_pixel(w, h, Rgba([210, 140, 110, 255])),
    );

    let hidden_path = ws.path("hidden_draft.png");
    save_png(
        &hidden_path,
        &RgbaImage::from_pixel(w, h, Rgba([245, 50, 195, 255])),
    );

    let created = app
        .create_project(
            "QA Multi-Layer Odd".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 30,
                background_hex: "#161920".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let pid = created.document.id;

    // 1. Background image layer with exposure lift
    let s = app
        .add_layer(
            &pid,
            "背景ベース".to_string(),
            LayerKind::Image,
            Some(bg_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("bg added");
    let bg_id = s.document.layers[0].id.clone();
    app.update_layer(
        &pid,
        &bg_id,
        LayerPatch {
            adjustment: Some(ColorAdjustment {
                exposure: 0.25,
                ..ColorAdjustment::default()
            }),
            name: None,
            visible: None,
            opacity: None,
            blend_mode: None,
            locked: None,
        },
        "gui",
    )
    .expect("bg exposure");

    // 2. Multiply layer (opacity 0.7, DropShadow + Stroke, offset + rotation)
    let s = app
        .add_layer(
            &pid,
            "乗算シェード".to_string(),
            LayerKind::Image,
            Some(mul_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("mul added");
    let mul_id = s.document.layers[1].id.clone();
    app.update_layer(
        &pid,
        &mul_id,
        LayerPatch {
            opacity: Some(0.7),
            blend_mode: Some(BlendMode::Multiply),
            name: None,
            visible: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("mul patched");
    app.set_layer_transform(
        &pid,
        &mul_id,
        LayerTransform {
            offset_x: 3.0,
            offset_y: -2.0,
            scale_x: 0.9,
            scale_y: 0.9,
            rotation_deg: 6.0,
            flip_x: false,
            flip_y: false,
        },
        "gui",
    )
    .expect("mul transformed");
    app.add_layer_effect(
        &pid,
        &mul_id,
        LayerEffectEntry {
            id: "fx_mul_shadow".to_string(),
            enabled: true,
            effect: LayerEffectKind::DropShadow {
                offset_x: 2.0,
                offset_y: 2.0,
                blur_radius: 1.5,
                color_hex: "#000000".to_string(),
                opacity: 0.6,
            },
        },
        "gui",
    )
    .expect("drop shadow");
    app.add_layer_effect(
        &pid,
        &mul_id,
        LayerEffectEntry {
            id: "fx_mul_stroke".to_string(),
            enabled: true,
            effect: LayerEffectKind::Stroke {
                width: 1.5,
                color_hex: "#f8fafc".to_string(),
                opacity: 0.9,
            },
        },
        "gui",
    )
    .expect("stroke");

    // 3. Adjustment layer (Levels + HSL + MaskHide + MaskReveal)
    let s = app
        .add_layer(
            &pid,
            "調整グレード".to_string(),
            LayerKind::Adjustment,
            None,
            "gui",
        )
        .expect("adj added");
    let adj_id = s.document.layers[2].id.clone();
    app.update_layer(
        &pid,
        &adj_id,
        LayerPatch {
            adjustment: Some(ColorAdjustment {
                levels: Some(LevelsAdjustment::rgb_only(8.0, 1.15, 248.0, 0.0, 255.0)),
                hsl: Some(HslAdjustment {
                    red: HslBandAdjustment {
                        hue: 10.0,
                        saturation: 12.0,
                        lightness: 0.0,
                    },
                    ..HslAdjustment::default()
                }),
                ..ColorAdjustment::default()
            }),
            name: None,
            visible: None,
            opacity: None,
            blend_mode: None,
            locked: None,
        },
        "gui",
    )
    .expect("adj updated");
    app.append_layer_brush_stroke(
        &pid,
        &adj_id,
        LayerBrushStroke {
            id: "adj_hide".to_string(),
            mode: BrushStrokeMode::MaskHide,
            points: vec![(10.0, 23.0), (24.0, 23.0)],
            radius_px: 8.0,
            hardness: 0.8,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            selection: None,
        },
        "gui",
    )
    .expect("adj mask hide");
    app.append_layer_brush_stroke(
        &pid,
        &adj_id,
        LayerBrushStroke {
            id: "adj_reveal".to_string(),
            mode: BrushStrokeMode::MaskReveal,
            points: vec![(20.0, 23.0)],
            radius_px: 5.0,
            hardness: 0.9,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            selection: None,
        },
        "gui",
    )
    .expect("adj mask reveal");

    // 4. Japanese Text layer (Screen, opacity 0.85, verified non-empty glyph rendering!)
    let s = app
        .add_text_layer(
            &pid,
            "新宿の夜景".to_string(),
            TextLayerSpec {
                text: "新宿の夜景".to_string(),
                font_family: "Noto Sans CJK JP".to_string(),
                font_size: 10.0,
                color_hex: "#fef08a".to_string(),
                align: TextAlign::Center,
                line_height: 1.2,
                outline_color_hex: Some("#0f172a".to_string()),
                outline_width: 1.0,
            },
            "gui",
        )
        .expect("text added");
    let text_id = s.document.layers[3].id.clone();
    app.update_layer(
        &pid,
        &text_id,
        LayerPatch {
            opacity: Some(0.85),
            blend_mode: Some(BlendMode::Screen),
            name: None,
            visible: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("text blend");

    // 5. Shape layer (RoundedRect, Overlay, sharpness, RoundedMask)
    let s = app
        .add_shape_layer(
            &pid,
            "角丸バッジ".to_string(),
            ShapeLayerSpec {
                kind: ShapeKind::RoundedRect,
                fill_hex: Some("#38bdf8".to_string()),
                stroke_hex: Some("#ffffff".to_string()),
                stroke_width: 1.0,
                corner_radius: 4.0,
                width_px: Some(20),
                height_px: Some(14),
            },
            "gui",
        )
        .expect("shape added");
    let shape_id = s.document.layers[4].id.clone();
    app.update_layer(
        &pid,
        &shape_id,
        LayerPatch {
            blend_mode: Some(BlendMode::Overlay),
            adjustment: Some(ColorAdjustment {
                sharpness: 0.4,
                ..ColorAdjustment::default()
            }),
            name: None,
            visible: None,
            opacity: None,
            locked: None,
        },
        "gui",
    )
    .expect("shape blend");
    app.add_layer_effect(
        &pid,
        &shape_id,
        LayerEffectEntry {
            id: "fx_shape_round".to_string(),
            enabled: true,
            effect: LayerEffectKind::RoundedMask { corner_radius: 4.0 },
        },
        "gui",
    )
    .expect("shape rounded mask");

    // 6. Hidden layer with >255B Japanese + emoji name & ColorDodge blend mode
    let long_emoji_name = format!("夜桜_🎨_{}", "桜".repeat(86));
    assert!(long_emoji_name.len() > 255);
    let s = app
        .add_layer(
            &pid,
            long_emoji_name.clone(),
            LayerKind::Image,
            Some(hidden_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("hidden added");
    let hidden_id = s.document.layers[5].id.clone();
    app.update_layer(
        &pid,
        &hidden_id,
        LayerPatch {
            visible: Some(false),
            opacity: Some(0.6),
            blend_mode: Some(BlendMode::ColorDodge),
            name: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("hidden patched");

    // Export PNG, JPEG, WebP, PSD
    let out_png = ws.path("work.png");
    let out_jpg = ws.path("work.jpg");
    let out_webp = ws.path("work.webp");
    let out_psd = ws.path("work.psd");
    let out_sht = ws.path("work.sht");

    app.export_project_image(&pid, &out_png.to_string_lossy(), ImageExportFormat::Png)
        .expect("PNG export");
    app.export_project_image(&pid, &out_jpg.to_string_lossy(), ImageExportFormat::Jpeg)
        .expect("JPEG export");
    app.export_project_image(&pid, &out_webp.to_string_lossy(), ImageExportFormat::Webp)
        .expect("WebP export");
    let psd_res = app
        .export_project_psd(&pid, &out_psd.to_string_lossy())
        .expect("PSD export");
    assert_eq!(
        (psd_res.width, psd_res.height, psd_res.layer_count),
        (w, h, 6)
    );

    // Check magic bytes & format parity MAE <= 6.0 / PSNR >= 28 dB
    let png_bytes = fs::read(&out_png).expect("png");
    let jpg_bytes = fs::read(&out_jpg).expect("jpg");
    let webp_bytes = fs::read(&out_webp).expect("webp");
    assert!(png_bytes.starts_with(b"\x89PNG"));
    assert!(jpg_bytes.starts_with(&[0xFF, 0xD8, 0xFF]));
    assert!(webp_bytes.starts_with(b"RIFF") && &webp_bytes[8..12] == b"WEBP");

    let png_img = decode_png(&png_bytes);
    let jpg_img = image::load_from_memory_with_format(&jpg_bytes, ImageFormat::Jpeg)
        .expect("jpg decodes")
        .to_rgba8();
    let webp_img = image::load_from_memory_with_format(&webp_bytes, ImageFormat::WebP)
        .expect("webp decodes")
        .to_rgba8();
    let (jpg_mae, jpg_psnr) = rgb_mae_psnr(&png_img, &jpg_img);
    let (webp_mae, webp_psnr) = rgb_mae_psnr(&png_img, &webp_img);
    assert!(
        jpg_mae <= 6.0 && jpg_psnr >= 28.0,
        "JPEG parity out of bounds: MAE={jpg_mae:.2}, PSNR={jpg_psnr:.2}"
    );
    assert!(
        webp_mae <= 6.0 && webp_psnr >= 28.0,
        "WebP parity out of bounds: MAE={webp_mae:.2}, PSNR={webp_psnr:.2}"
    );

    // Save `.sht` -> reload in fresh ShitateyaApp instance -> bit-for-bit identical PNG!
    app.save_project_to_path(&pid, &out_sht.to_string_lossy())
        .expect("save .sht");
    let reopened = ShitateyaApp::with_in_memory_presets();
    let loaded = reopened
        .open_project_from_path(&out_sht.to_string_lossy(), "gui")
        .expect("load .sht");
    let out_png_reloaded = ws.path("work_reloaded.png");
    reopened
        .export_project_image(
            &loaded.document.id,
            &out_png_reloaded.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("reloaded PNG export");
    let png_reloaded = decode_png(&fs::read(&out_png_reloaded).expect("reloaded png"));
    assert_eq!(
        png_img.as_raw(),
        png_reloaded.as_raw(),
        ".sht save/reload PNG output must be bit-for-bit identical"
    );

    // Strict independent binary PSD verification + external `psd` crate verification
    let psd_bytes = fs::read(&out_psd).expect("psd bytes");
    let strict = parse_psd_strict(&psd_bytes);
    assert_eq!((strict.width, strict.height), (w, h));
    assert_eq!(strict.layers.len(), 6);
    assert_eq!(
        strict.flattened_rgba8,
        *png_img.as_raw(),
        "PSD Section 5 merged image must match exported PNG byte-for-byte"
    );

    let parsed = Psd::from_bytes(&psd_bytes).expect("psd crate parses odd multi-layer PSD");
    assert_eq!((parsed.width(), parsed.height()), (w, h));
    assert_eq!(parsed.depth(), PsdDepth::Eight);
    assert_eq!(parsed.color_mode(), ColorMode::Rgb);
    assert_eq!(parsed.layers().len(), 6);
    assert_eq!(parsed.rgba(), *png_img.as_raw());

    let expected_meta = [
        ("背景ベース", *b"norm", 255u8, true),
        ("乗算シェード", *b"mul ", 179u8, true),
        ("調整グレード", *b"norm", 255u8, true),
        ("新宿の夜景", *b"scrn", 217u8, true),
        ("角丸バッジ", *b"over", 255u8, true),
        (long_emoji_name.as_str(), *b"div ", 153u8, false),
    ];
    for (idx, (exp_name, exp_key, exp_opacity, exp_vis)) in expected_meta.iter().enumerate() {
        let sl = &strict.layers[idx];
        assert_eq!((sl.width, sl.height), (w, h), "layer {idx} dimensions");
        assert_eq!(sl.name, *exp_name, "layer {idx} name");
        assert_eq!(sl.blend_key, *exp_key, "layer {idx} 4CC");
        assert_eq!(sl.opacity, *exp_opacity, "layer {idx} opacity");
        assert_eq!(sl.clipping, 0);
        let expected_flag = if *exp_vis { 0x00 } else { 0x02 };
        assert_eq!(sl.flags & 0x02, expected_flag, "layer {idx} Adobe flag");
    }

    // Verify Japanese text layer actually rendered non-transparent glyphs in Section 4b!
    let text_non_transparent = strict.layers[3]
        .rgba8
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|px| px[3] > 20)
        .count();
    assert!(
        text_non_transparent >= 20,
        "Japanese text layer '新宿の夜景' must contain rendered glyph pixels, got {text_non_transparent}"
    );
    // Verify hidden layer preserved its magenta pixels in Section 4b!
    assert_eq!(&strict.layers[5].rgba8[0..4], &[245, 50, 195, 255]);

    // Roundtrip re-import into ShitateyaApp::import_psd
    let imp_proj = reopened
        .create_project(
            "Reimport Odd".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("reimport proj");
    let imported = reopened
        .import_psd(&imp_proj.document.id, &out_psd.to_string_lossy(), "gui")
        .expect("import_psd");
    assert_eq!(imported.document.layers.len(), 6);
    assert_eq!(imported.document.layers[3].name, "新宿の夜景");
    assert_eq!(imported.document.layers[5].name, long_emoji_name);
    assert!(!imported.document.layers[5].visible);
    assert_eq!(
        imported.document.layers[5].blend_mode,
        BlendMode::ColorDodge
    );

    // Cropped PNG vs PSD parity
    app.apply_crop(
        &pid,
        Some(CropRect {
            x: 10,
            y: 6,
            width: 35,
            height: 25,
            rotation_deg: 0.0,
        }),
        "gui",
    )
    .expect("crop applied");
    let crop_png_path = ws.path("work_crop.png");
    let crop_psd_path = ws.path("work_crop.psd");
    app.export_project_image(
        &pid,
        &crop_png_path.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("crop png");
    app.export_project_psd(&pid, &crop_psd_path.to_string_lossy())
        .expect("crop psd");
    let crop_png = decode_png(&fs::read(&crop_png_path).expect("crop png bytes"));
    let crop_psd_strict = parse_psd_strict(&fs::read(&crop_psd_path).expect("crop psd bytes"));
    assert_eq!((crop_psd_strict.width, crop_psd_strict.height), (35, 25));
    assert_eq!(crop_psd_strict.flattened_rgba8, *crop_png.as_raw());

    // Sub-rect non-zero offset PSD (`top: 5, left: 7, width: 11, height: 9`) + `luni` odd/even & 251-255B boundary
    let mut sub_rgba = vec![0u8; 11 * 9 * 4];
    for px in sub_rgba.as_chunks_mut::<4>().0 {
        *px = [20, 180, 240, 255];
    }
    let boundary_names = [
        "偶".repeat(2),                         // even UTF-16 units (2)
        "奇".repeat(3),                         // odd UTF-16 units (3)
        "a".repeat(251),                        // exact MAX_PASCAL_NAME_BYTES
        "b".repeat(254),                        // between 251 and 255
        format!("絵文字🎨{}", "あ".repeat(84)), // surrogate pair + >255B UTF-8
    ];
    let sub_layers: Vec<PsdExportLayer> = boundary_names
        .iter()
        .enumerate()
        .map(|(i, name)| PsdExportLayer {
            name: name.clone(),
            top: 5 + i as i32,
            left: 7 + i as i32,
            width: 11,
            height: 9,
            opacity: 200,
            blend_mode: RenderBlendMode::SoftLight,
            visible: i % 2 == 0,
            rgba8: sub_rgba.clone(),
        })
        .collect();
    let sub_bytes = export_psd_bytes(&PsdExportDocument {
        width: 63,
        height: 47,
        layers: sub_layers,
        flattened_rgba8: vec![30u8; 63 * 47 * 4],
    })
    .expect("sub-rect psd encodes");
    let sub_strict = parse_psd_strict(&sub_bytes);
    let sub_parsed = Psd::from_bytes(&sub_bytes).expect("sub-rect psd parses");
    for (i, name) in boundary_names.iter().enumerate() {
        assert_eq!(sub_strict.layers[i].name, *name);
        assert_eq!(sub_strict.layers[i].top, 5 + i as i32);
        assert_eq!(sub_strict.layers[i].left, 7 + i as i32);
        assert_eq!(
            sub_strict.layers[i].flags & 0x02,
            if i % 2 == 0 { 0x00 } else { 0x02 }
        );
        let ext = sub_parsed.layers().iter().rev().nth(i).expect("psd layer");
        assert_eq!(ext.name(), name);
        assert_eq!(
            (ext.layer_top(), ext.layer_left()),
            (5 + i as i32, 7 + i as i32)
        );
        let idx = ((5 + i) * 63 + (7 + i)) * 4;
        assert_eq!(&ext.rgba()[idx..idx + 4], &[20, 180, 240, 255]);
    }

    // All 18 blend modes raw 4CC (verified against independent Adobe PSD literal table) + import_psd roundtrip
    let all_18: [(BlendMode, &[u8; 4]); 18] = [
        (BlendMode::Normal, b"norm"),
        (BlendMode::Multiply, b"mul "),
        (BlendMode::Screen, b"scrn"),
        (BlendMode::Overlay, b"over"),
        (BlendMode::Darken, b"dark"),
        (BlendMode::Lighten, b"lite"),
        (BlendMode::SoftLight, b"sLit"),
        (BlendMode::HardLight, b"hLit"),
        (BlendMode::ColorDodge, b"div "),
        (BlendMode::ColorBurn, b"idiv"),
        (BlendMode::LinearDodge, b"lddg"),
        (BlendMode::LinearBurn, b"lbrn"),
        (BlendMode::Difference, b"diff"),
        (BlendMode::Exclusion, b"smud"),
        (BlendMode::Hue, b"hue "),
        (BlendMode::Saturation, b"sat "),
        (BlendMode::Color, b"colr"),
        (BlendMode::Luminosity, b"lum "),
    ];
    let p18 = reopened
        .create_project(
            "All 18".to_string(),
            CanvasSpec {
                width: 9,
                height: 7,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("p18");
    let px_path = ws.path("solid_9x7.png");
    save_png(
        &px_path,
        &RgbaImage::from_pixel(9, 7, Rgba([120, 140, 160, 255])),
    );
    for (idx, &(bm, _)) in all_18.iter().enumerate() {
        let s = reopened
            .add_layer(
                &p18.document.id,
                format!("M{idx}"),
                LayerKind::Image,
                Some(px_path.to_string_lossy().into_owned()),
                "gui",
            )
            .expect("layer");
        let lid = s.document.layers[idx].id.clone();
        reopened
            .update_layer(
                &p18.document.id,
                &lid,
                LayerPatch {
                    blend_mode: Some(bm),
                    name: None,
                    visible: None,
                    opacity: None,
                    adjustment: None,
                    locked: None,
                },
                "gui",
            )
            .expect("mode");
    }
    let p18_psd = ws.path("all18.psd");
    reopened
        .export_project_psd(&p18.document.id, &p18_psd.to_string_lossy())
        .expect("18 psd");
    let p18_strict = parse_psd_strict(&fs::read(&p18_psd).expect("read 18 psd"));
    for (idx, &(_, expected_key)) in all_18.iter().enumerate() {
        assert_eq!(p18_strict.layers[idx].blend_key, *expected_key);
    }
    let p18_imp_proj = reopened
        .create_project(
            "All 18 Imp".to_string(),
            CanvasSpec {
                width: 9,
                height: 7,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("imp");
    let p18_imp = reopened
        .import_psd(&p18_imp_proj.document.id, &p18_psd.to_string_lossy(), "gui")
        .expect("imp 18");
    let got_modes: Vec<BlendMode> = p18_imp
        .document
        .layers
        .iter()
        .map(|l| l.blend_mode)
        .collect();
    let exp_modes: Vec<BlendMode> = all_18.iter().map(|&(bm, _)| bm).collect();
    assert_eq!(got_modes, exp_modes);
}
