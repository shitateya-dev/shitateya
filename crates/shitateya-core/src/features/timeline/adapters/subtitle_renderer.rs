use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use image::{ImageFormat, RgbaImage};
use serde::Serialize;

use crate::features::timeline::domain::{
    build_subtitle_overlay_svg, cue_requires_cjk_font, SubtitleCue, SubtitlePosition, TimelineError,
};

static RSVG_CONVERT_AVAILABLE: OnceLock<bool> = OnceLock::new();
static PYTHON_PILLOW_AVAILABLE: OnceLock<bool> = OnceLock::new();
static PANGO_VIEW_AVAILABLE: OnceLock<bool> = OnceLock::new();
static SUB_PREVIEW_COUNTER: AtomicU64 = AtomicU64::new(1);

const MACOS_CJK_FONT_CANDIDATES: &[&str] = &[
    "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W5.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W4.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
];

const LINUX_CJK_FONT_CANDIDATES: &[&str] = &[
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansJP-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansJP-Regular.ttf",
    "/usr/share/fonts/opentype/ipafont-gothic/ipagp.ttf",
    "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf",
    "/usr/share/fonts/truetype/takao-gothic/TakaoPGothic.ttf",
    "/usr/share/fonts/truetype/vlgothic/VL-PGothic-Regular.ttf",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
];

const LATIN_FALLBACK_FONT_CANDIDATES: &[&str] = &[
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Helvetica.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
];

/// Resolves an existing OS font file path suitable for FFmpeg `drawtext` or Pillow.
/// When `needs_cjk` is true, only CJK-capable font files are returned so Japanese
/// text never falls back to tofu (`□□□`).
pub fn resolve_system_font_path(requested_family: &str, needs_cjk: bool) -> Option<PathBuf> {
    let trimmed = requested_family.trim();
    if !trimmed.is_empty() {
        let direct = Path::new(trimmed);
        if direct.is_file() {
            return Some(direct.to_path_buf());
        }
    }

    for candidate in MACOS_CJK_FONT_CANDIDATES
        .iter()
        .chain(LINUX_CJK_FONT_CANDIDATES.iter())
    {
        let path = Path::new(candidate);
        if path.is_file() {
            return Some(path.to_path_buf());
        }
    }

    if !needs_cjk {
        for candidate in LATIN_FALLBACK_FONT_CANDIDATES {
            let path = Path::new(candidate);
            if path.is_file() {
                return Some(path.to_path_buf());
            }
        }
    }

    None
}

/// Renders all subtitle cues into transparent `width x height` PNG files inside `out_dir`,
/// returning one PNG path per cue in input order.
pub fn render_subtitle_cues_to_pngs(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, TimelineError> {
    if cues.is_empty() {
        return Ok(Vec::new());
    }
    fs::create_dir_all(out_dir).map_err(|err| {
        TimelineError::Export(format!(
            "Failed to create temporary subtitle overlay directory: {err}"
        ))
    })?;

    if is_rsvg_convert_available() {
        return render_cues_with_rsvg(cues, width, height, out_dir);
    }

    #[cfg(target_os = "macos")]
    if is_swift_available() {
        return render_cues_with_macos_swift(cues, width, height, out_dir);
    }

    if is_python_pillow_available() {
        return render_cues_with_python_pillow(cues, width, height, out_dir);
    }

    if is_pango_view_available() {
        return render_cues_with_pango_view(cues, width, height, out_dir);
    }

    Err(TimelineError::Export(
        "No subtitle PNG renderer available (install librsvg/rsvg-convert, python3-pil, or pango-view)"
            .to_string(),
    ))
}

/// Renders a single subtitle cue to an RGBA image for timeline frame preview.
pub fn render_subtitle_cue_rgba(cue: &SubtitleCue, width: u32, height: u32) -> Option<RgbaImage> {
    if is_rsvg_convert_available() {
        let svg = build_subtitle_overlay_svg(cue, width, height);
        let mut child = Command::new("rsvg-convert")
            .args(["-w", &width.to_string(), "-h", &height.to_string()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(svg.as_bytes()).ok()?;
        }
        let output = child.wait_with_output().ok()?;
        if output.status.success() && !output.stdout.is_empty() {
            return image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
                .ok()
                .map(|img| img.to_rgba8());
        }
    }

    let seq = SUB_PREVIEW_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_dir = std::env::temp_dir().join(format!(
        "shitateya_sub_preview_{}_{seq}",
        std::process::id()
    ));
    let rendered =
        render_subtitle_cues_to_pngs(std::slice::from_ref(cue), width, height, &temp_dir)
            .ok()
            .and_then(|paths| paths.into_iter().next())
            .and_then(|png_path| image::open(png_path).ok().map(|img| img.to_rgba8()));
    let _ = fs::remove_dir_all(&temp_dir);
    rendered
}

fn is_rsvg_convert_available() -> bool {
    *RSVG_CONVERT_AVAILABLE.get_or_init(|| {
        Command::new("rsvg-convert")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

#[cfg(target_os = "macos")]
fn is_swift_available() -> bool {
    static SWIFT_AVAILABLE: OnceLock<bool> = OnceLock::new();
    *SWIFT_AVAILABLE.get_or_init(|| {
        Command::new("swift")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

fn is_python_pillow_available() -> bool {
    *PYTHON_PILLOW_AVAILABLE.get_or_init(|| {
        Command::new("python3")
            .args(["-c", "import PIL"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

fn is_pango_view_available() -> bool {
    *PANGO_VIEW_AVAILABLE.get_or_init(|| {
        Command::new("pango-view")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

fn render_cues_with_rsvg(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, TimelineError> {
    let mut paths = Vec::with_capacity(cues.len());
    let w_arg = width.to_string();
    let h_arg = height.to_string();

    for (idx, cue) in cues.iter().enumerate() {
        let svg = build_subtitle_overlay_svg(cue, width, height);
        let png_path = out_dir.join(format!("cue_{idx:04}.png"));
        let mut child = Command::new("rsvg-convert")
            .args(["-w", &w_arg, "-h", &h_arg, "-o"])
            .arg(&png_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                TimelineError::Export(format!(
                    "Failed to launch rsvg-convert for subtitles: {err}"
                ))
            })?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(svg.as_bytes()).map_err(|err| {
                TimelineError::Export(format!("Failed to write SVG to rsvg-convert: {err}"))
            })?;
        }

        let output = child.wait_with_output().map_err(|err| {
            TimelineError::Export(format!("Failed waiting for rsvg-convert: {err}"))
        })?;
        if !output.status.success() || !png_path.is_file() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(TimelineError::Export(format!(
                "rsvg-convert failed for subtitle cue '{}': {}",
                cue.id,
                stderr.trim()
            )));
        }
        paths.push(png_path);
    }

    Ok(paths)
}

#[derive(Serialize)]
struct SubtitleRenderTask {
    text: String,
    font_family: String,
    font_path: Option<String>,
    font_size: u32,
    color_hex: String,
    outline_color_hex: String,
    outline_width: f64,
    background_hex: String,
    background_opacity: f64,
    position: &'static str,
    offset_x: f64,
    offset_y: f64,
    output_path: String,
}

#[derive(Serialize)]
struct SubtitleRenderManifest {
    width: u32,
    height: u32,
    tasks: Vec<SubtitleRenderTask>,
}

fn build_manifest(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> (SubtitleRenderManifest, Vec<PathBuf>) {
    let mut paths = Vec::with_capacity(cues.len());
    let mut tasks = Vec::with_capacity(cues.len());

    for (idx, cue) in cues.iter().enumerate() {
        let png_path = out_dir.join(format!("cue_{idx:04}.png"));
        let font_size = ((f64::from(cue.style.font_size) * f64::from(height) / 1080.0)
            .round()
            .clamp(12.0, 240.0)) as u32;
        let font_path =
            resolve_system_font_path(&cue.style.font_family, cue_requires_cjk_font(cue))
                .map(|p| p.to_string_lossy().to_string());
        let position = match cue.style.position {
            SubtitlePosition::Top => "top",
            SubtitlePosition::Center => "center",
            SubtitlePosition::Bottom => "bottom",
        };
        tasks.push(SubtitleRenderTask {
            text: cue.text.trim().to_string(),
            font_family: cue.style.font_family.clone(),
            font_path,
            font_size,
            color_hex: cue.style.color_hex.clone(),
            outline_color_hex: cue.style.outline_color_hex.clone(),
            outline_width: cue.style.outline_width,
            background_hex: cue.style.background_hex.clone(),
            background_opacity: cue.style.background_opacity,
            position,
            offset_x: cue.style.offset_x,
            offset_y: cue.style.offset_y,
            output_path: png_path.to_string_lossy().to_string(),
        });
        paths.push(png_path);
    }

    (
        SubtitleRenderManifest {
            width,
            height,
            tasks,
        },
        paths,
    )
}

#[cfg(target_os = "macos")]
fn render_cues_with_macos_swift(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, TimelineError> {
    let (manifest, paths) = build_manifest(cues, width, height, out_dir);
    let manifest_path = out_dir.join("manifest.json");
    let script_path = out_dir.join("render_subtitles.swift");

    let manifest_json = serde_json::to_string(&manifest).map_err(|err| {
        TimelineError::Export(format!("Failed to serialize subtitle manifest: {err}"))
    })?;
    fs::write(&manifest_path, manifest_json).map_err(|err| {
        TimelineError::Export(format!("Failed to write subtitle manifest: {err}"))
    })?;

    let swift_script = r##"
import Foundation
import AppKit

struct TaskItem: Decodable {
    let text: String
    let font_family: String
    let font_size: Int
    let color_hex: String
    let outline_color_hex: String
    let outline_width: Double
    let background_hex: String
    let background_opacity: Double
    let position: String
    let offset_x: Double
    let offset_y: Double
    let output_path: String
}

struct Manifest: Decodable {
    let width: Int
    let height: Int
    let tasks: [TaskItem]
}

func parseColor(_ hex: String, alpha: CGFloat = 1.0, fallback: NSColor = .white) -> NSColor {
    let clean = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
    guard clean.count == 6, let value = UInt32(clean, radix: 16) else { return fallback.withAlphaComponent(alpha) }
    let r = CGFloat((value >> 16) & 0xFF) / 255.0
    let g = CGFloat((value >> 8) & 0xFF) / 255.0
    let b = CGFloat(value & 0xFF) / 255.0
    return NSColor(calibratedRed: r, green: g, blue: b, alpha: alpha)
}

let manifestUrl = URL(fileURLWithPath: CommandLine.arguments[1])
let data = try Data(contentsOf: manifestUrl)
let manifest = try JSONDecoder().decode(Manifest.self, from: data)
let canvasW = CGFloat(manifest.width)
let canvasH = CGFloat(manifest.height)

for task in manifest.tasks {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: manifest.width,
        pixelsHigh: manifest.height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .calibratedRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { continue }
    rep.size = NSSize(width: canvasW, height: canvasH)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: canvasW, height: canvasH).fill()

    let fontSize = CGFloat(task.font_size)
    let font = NSFont(name: "HiraginoSans-W6", size: fontSize)
        ?? NSFont(name: "HiraKakuProN-W6", size: fontSize)
        ?? NSFont.boldSystemFont(ofSize: fontSize)
    let para = NSMutableParagraphStyle()
    para.alignment = .center
    para.lineBreakMode = .byWordWrapping

    let fillColor = parseColor(task.color_hex, fallback: .white)
    let strokeColor = parseColor(task.outline_color_hex, fallback: .black)
    let maxTextW = canvasW * 0.86

    let baseAttrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: fillColor,
        .paragraphStyle: para
    ]
    let nsText = NSString(string: task.text)
    let bounds = nsText.boundingRect(
        with: NSSize(width: maxTextW, height: canvasH * 0.8),
        options: [.usesLineFragmentOrigin, .usesFontLeading],
        attributes: baseAttrs
    )

    let padX = max(8.0, fontSize * 0.55)
    let padY = max(6.0, fontSize * 0.32)
    let boxW = min(canvasW * 0.96, bounds.width + padX * 2.0)
    let boxH = min(canvasH * 0.92, bounds.height + padY * 2.0)
    let centerX = min(max(boxW * 0.5, canvasW * (0.5 + CGFloat(task.offset_x))), max(0.0, canvasW - boxW * 0.5))
    let boxX = max(0.0, min(canvasW - boxW, centerX - boxW * 0.5))

    let topY: CGFloat
    switch task.position {
    case "top":
        topY = canvasH * (0.08 + CGFloat(task.offset_y))
    case "center":
        topY = canvasH * (0.5 + CGFloat(task.offset_y)) - boxH * 0.5
    default:
        topY = canvasH * (0.92 + CGFloat(task.offset_y)) - boxH
    }
    let clampedTopY = max(0.0, min(canvasH - boxH, topY))
    // AppKit origin is bottom-left
    let cocoaBoxY = canvasH - clampedTopY - boxH
    let boxRect = NSRect(x: boxX, y: cocoaBoxY, width: boxW, height: boxH)

    if task.background_opacity > 0.01 {
        let bgColor = parseColor(task.background_hex, alpha: CGFloat(min(1.0, max(0.0, task.background_opacity))), fallback: .black)
        bgColor.setFill()
        let cornerR = min(24.0, max(4.0, fontSize * 0.24))
        NSBezierPath(roundedRect: boxRect, xRadius: cornerR, yRadius: cornerR).fill()
    }

    let textRect = NSRect(
        x: boxX + padX,
        y: cocoaBoxY + padY,
        width: max(1.0, boxW - padX * 2.0),
        height: max(1.0, boxH - padY * 2.0)
    )
    if task.outline_width > 0.05 {
        var strokeAttrs = baseAttrs
        strokeAttrs[.strokeColor] = strokeColor
        strokeAttrs[.strokeWidth] = NSNumber(value: task.outline_width * 2.5)
        nsText.draw(with: textRect, options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: strokeAttrs)
    }
    nsText.draw(with: textRect, options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: baseAttrs)
    NSGraphicsContext.restoreGraphicsState()

    if let pngData = rep.representation(using: .png, properties: [:]) {
        try pngData.write(to: URL(fileURLWithPath: task.output_path))
    }
}
"##;
    fs::write(&script_path, swift_script).map_err(|err| {
        TimelineError::Export(format!("Failed to write macOS subtitle script: {err}"))
    })?;

    let output = Command::new("swift")
        .arg(&script_path)
        .arg(&manifest_path)
        .output()
        .map_err(|err| {
            TimelineError::Export(format!("Failed to execute swift subtitle renderer: {err}"))
        })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(TimelineError::Export(format!(
            "macOS Swift subtitle renderer failed: {}",
            stderr.trim()
        )));
    }
    for path in &paths {
        if !path.is_file() {
            return Err(TimelineError::Export(format!(
                "macOS Swift subtitle renderer did not produce {}",
                path.display()
            )));
        }
    }
    Ok(paths)
}

fn render_cues_with_python_pillow(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, TimelineError> {
    let (manifest, paths) = build_manifest(cues, width, height, out_dir);
    let manifest_path = out_dir.join("manifest.json");
    let manifest_json = serde_json::to_string(&manifest).map_err(|err| {
        TimelineError::Export(format!("Failed to serialize subtitle manifest: {err}"))
    })?;
    fs::write(&manifest_path, manifest_json).map_err(|err| {
        TimelineError::Export(format!("Failed to write subtitle manifest: {err}"))
    })?;

    let py_script = r##"
import json, sys
from PIL import Image, ImageDraw, ImageFont

def parse_hex(h, alpha=255, fallback=(255,255,255)):
    s = h.strip().lstrip("#")
    if len(s) == 6:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), alpha)
    return (*fallback, alpha)

with open(sys.argv[1], "r", encoding="utf-8") as f:
    m = json.load(f)

w, h = m["width"], m["height"]
for task in m["tasks"]:
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    font_size = max(12, int(task["font_size"]))
    font = None
    if task.get("font_path"):
        try:
            font = ImageFont.truetype(task["font_path"], font_size)
        except Exception:
            font = None
    if font is None:
        font = ImageFont.load_default()
    text = task["text"]
    stroke_w = max(0, int(round(task["outline_width"] * max(0.5, h / 1080.0))))
    bbox = draw.multiline_textbbox((0, 0), text, font=font, align="center", stroke_width=stroke_w)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    pad_x, pad_y = max(8, int(font_size * 0.55)), max(6, int(font_size * 0.32))
    box_w, box_h = min(int(w * 0.96), tw + pad_x * 2), min(int(h * 0.92), th + pad_y * 2)
    cx = max(box_w // 2, min(w - box_w // 2, int(w * (0.5 + task["offset_x"]))))
    bx = max(0, min(w - box_w, cx - box_w // 2))
    pos = task["position"]
    if pos == "top":
        by = int(h * (0.08 + task["offset_y"]))
    elif pos == "center":
        by = int(h * (0.5 + task["offset_y"]) - box_h / 2)
    else:
        by = int(h * (0.92 + task["offset_y"]) - box_h)
    by = max(0, min(h - box_h, by))
    bg_op = float(task["background_opacity"])
    if bg_op > 0.01:
        bg_rgba = parse_hex(task["background_hex"], int(round(max(0.0, min(1.0, bg_op)) * 255)), (0, 0, 0))
        rad = max(4, min(24, int(font_size * 0.24)))
        draw.rounded_rectangle([bx, by, bx + box_w, by + box_h], radius=rad, fill=bg_rgba)
    tx = bx + (box_w - tw) // 2 - bbox[0]
    ty = by + (box_h - th) // 2 - bbox[1]
    draw.multiline_text(
        (tx, ty),
        text,
        font=font,
        fill=parse_hex(task["color_hex"], 255, (255, 255, 255)),
        align="center",
        stroke_width=stroke_w,
        stroke_fill=parse_hex(task["outline_color_hex"], 255, (0, 0, 0)),
    )
    img.save(task["output_path"], "PNG")
"##;

    let output = Command::new("python3")
        .args(["-c", py_script])
        .arg(&manifest_path)
        .output()
        .map_err(|err| {
            TimelineError::Export(format!("Failed to invoke python3 Pillow renderer: {err}"))
        })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(TimelineError::Export(format!(
            "python3 Pillow subtitle renderer failed: {}",
            stderr.trim()
        )));
    }
    Ok(paths)
}

fn render_cues_with_pango_view(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, TimelineError> {
    let mut paths = Vec::with_capacity(cues.len());
    for (idx, cue) in cues.iter().enumerate() {
        let raw_png = out_dir.join(format!("cue_{idx:04}_raw.png"));
        let final_png = out_dir.join(format!("cue_{idx:04}.png"));
        let font_size = ((f64::from(cue.style.font_size) * f64::from(height) / 1080.0)
            .round()
            .clamp(12.0, 240.0)) as u32;
        let font_desc = format!("{} Bold {}", cue.style.font_family, font_size);
        let output = Command::new("pango-view")
            .args([
                "--no-display",
                "--background=transparent",
                "--align=center",
                "--font",
                &font_desc,
                "--foreground",
                &cue.style.color_hex,
                "--width",
                &((f64::from(width) * 0.86).round() as u32).to_string(),
                "-t",
                cue.text.trim(),
                "-o",
            ])
            .arg(&raw_png)
            .output()
            .map_err(|err| TimelineError::Export(format!("Failed to invoke pango-view: {err}")))?;
        if !output.status.success() || !raw_png.is_file() {
            return Err(TimelineError::Export(format!(
                "pango-view failed for subtitle cue '{}'",
                cue.id
            )));
        }

        let fg = image::open(&raw_png)
            .map_err(|err| TimelineError::Export(format!("Failed to open pango-view PNG: {err}")))?
            .to_rgba8();
        let mut canvas = RgbaImage::from_pixel(width, height, image::Rgba([0, 0, 0, 0]));
        let (fw, fh) = fg.dimensions();
        let x = ((f64::from(width) * (0.5 + cue.style.offset_x) - f64::from(fw) * 0.5).round()
            as i64)
            .clamp(0, i64::from(width.saturating_sub(fw)));
        let y = match cue.style.position {
            SubtitlePosition::Top => (f64::from(height) * (0.08 + cue.style.offset_y)).round(),
            SubtitlePosition::Center => {
                f64::from(height) * (0.5 + cue.style.offset_y) - f64::from(fh) * 0.5
            }
            SubtitlePosition::Bottom => {
                f64::from(height) * (0.92 + cue.style.offset_y) - f64::from(fh)
            }
        }
        .clamp(0.0, f64::from(height.saturating_sub(fh))) as i64;
        image::imageops::overlay(&mut canvas, &fg, x, y);
        canvas.save(&final_png).map_err(|err| {
            TimelineError::Export(format!("Failed to save composited subtitle PNG: {err}"))
        })?;
        let _ = fs::remove_file(&raw_png);
        paths.push(final_png);
    }
    Ok(paths)
}
