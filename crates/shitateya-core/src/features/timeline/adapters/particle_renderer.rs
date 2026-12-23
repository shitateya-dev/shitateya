//! 決定論的パーティクル（雨／紙吹雪）の単一ラスタライザおよび FFmpeg ストリーミング供給器。
//!
//! 確認再生（`frame_renderer`）と実動画書き出し（`ffmpeg_exporter`）の両方が
//! [`render_particle_layers_frame_rgba`] を共有し、同じ前後配置（`Behind` / `Front`）で合成することで
//! 連続再生・シーク・`.sht` 保存再読込・二度書き出しの 4 経路で粒配置を完全一致させる。

use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use image::RgbaImage;
use resvg::tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Transform};

use crate::features::timeline::domain::{
    evaluate_particle_layer_at_frame_rational, particles_active_frame_span_rational, ParticleKind,
    ParticleLayer, ParticleLayerDepth, RationalFps, TimelineError,
};

static PARTICLE_FIFO_COUNTER: AtomicU64 = AtomicU64::new(1);

/// 確認再生キャンバスへ、指定前後区分（`Behind` / `Front`）の有効パーティクルを直接合成する（有理数 fps 基準）。
pub fn composite_particle_layers_onto_canvas_rational(
    canvas: &mut RgbaImage,
    layers: &[ParticleLayer],
    depth: ParticleLayerDepth,
    frame_index: u64,
    rate: RationalFps,
    scale: f64,
) -> Result<(), TimelineError> {
    if layers.is_empty() {
        return Ok(());
    }
    let Some(rendered) = render_particle_layers_frame_rgba_rational(
        layers,
        depth,
        frame_index,
        rate,
        canvas.width(),
        canvas.height(),
        scale,
    )?
    else {
        return Ok(());
    };
    composite_straight_rgba_over(canvas, &rendered);
    Ok(())
}

/// 指定前後区分（`Behind` / `Front`）の全有効パーティクルを透過フルキャンバス直アルファ RGBA 画像として描画する（有理数 fps 基準）。
///
/// 該当フレーム・該当区分に描画すべき粒が 1 つも無い場合は `Ok(None)` を返す。
pub fn render_particle_layers_frame_rgba_rational(
    layers: &[ParticleLayer],
    depth: ParticleLayerDepth,
    frame_index: u64,
    rate: RationalFps,
    width: u32,
    height: u32,
    scale: f64,
) -> Result<Option<RgbaImage>, TimelineError> {
    if layers.is_empty() || width == 0 || height == 0 {
        return Ok(None);
    }

    let mut has_any = false;
    let mut evaluated = Vec::new();
    for layer in layers {
        if !layer.enabled || layer.depth != depth {
            continue;
        }
        let particles = evaluate_particle_layer_at_frame_rational(
            layer,
            frame_index,
            rate,
            width,
            height,
            scale,
        );
        if !particles.is_empty() {
            has_any = true;
            evaluated.push(particles);
        }
    }
    if !has_any {
        return Ok(None);
    }

    let mut pixmap = Pixmap::new(width, height).ok_or_else(|| {
        TimelineError::Preview(format!(
            "パーティクル描画サイズが不正です: {width}x{height}"
        ))
    })?;

    for particles in evaluated {
        for p in particles {
            let hw = (p.width_px * 0.5) as f32;
            let hh = (p.height_px * 0.5) as f32;
            let mut pb = PathBuilder::new();
            match p.kind {
                ParticleKind::Rain => {
                    // 進行方向に沿った丸みのあるカプセル形状で描き、低解像度でも高解像度でも滑らかに見せる。
                    let r = hw.min(hh);
                    let body_hh = (hh - r).max(0.0);
                    pb.move_to(-hw, -body_hh);
                    pb.quad_to(-hw, -hh, 0.0, -hh);
                    pb.quad_to(hw, -hh, hw, -body_hh);
                    pb.line_to(hw, body_hh);
                    pb.quad_to(hw, hh, 0.0, hh);
                    pb.quad_to(-hw, hh, -hw, body_hh);
                    pb.close();
                }
                ParticleKind::Confetti => {
                    pb.move_to(-hw, -hh);
                    pb.line_to(hw, -hh);
                    pb.line_to(hw, hh);
                    pb.line_to(-hw, hh);
                    pb.close();
                }
            }
            let Some(path) = pb.finish() else {
                continue;
            };
            let mut paint = Paint {
                anti_alias: true,
                ..Paint::default()
            };
            paint.set_color(Color::from_rgba8(
                p.rgba[0], p.rgba[1], p.rgba[2], p.rgba[3],
            ));
            let transform = Transform::from_rotate(p.rotation_rad.to_degrees() as f32)
                .post_translate(p.x_px as f32, p.y_px as f32);
            pixmap.fill_path(&path, &paint, FillRule::Winding, transform, None);
        }
    }

    let mut rgba = Vec::with_capacity(pixmap.data().len());
    for px in pixmap.pixels() {
        let c = px.demultiply();
        rgba.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    let img = RgbaImage::from_raw(width, height, rgba).ok_or_else(|| {
        TimelineError::Preview("パーティクル RGBA バッファの組み立てに失敗しました".to_string())
    })?;
    Ok(Some(img))
}

fn composite_straight_rgba_over(dst: &mut RgbaImage, src: &RgbaImage) {
    let dst_raw = dst.as_mut();
    let src_raw = src.as_raw();
    debug_assert_eq!(dst_raw.len(), src_raw.len());
    for (d, s) in dst_raw
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(src_raw.as_chunks::<4>().0.iter())
    {
        let sa = f32::from(s[3]) / 255.0;
        if sa <= 0.0 {
            continue;
        }
        if sa >= 1.0 {
            d.copy_from_slice(s);
            continue;
        }
        let da = f32::from(d[3]) / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 1e-6 {
            d.copy_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        let inv_out = 1.0 / out_a;
        for c in 0..3 {
            let sr = f32::from(s[c]) / 255.0;
            let dr = f32::from(d[c]) / 255.0;
            let out_c = (sr * sa + dr * da * (1.0 - sa)) * inv_out;
            d[c] = (out_c.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        d[3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}

/// FFmpeg 実書き出しへ単一の前後区分（`Behind` または `Front`）のパーティクルを供給する FIFO セッション。
#[cfg(unix)]
pub(crate) struct ParticleFifoSession {
    fifo_dir: PathBuf,
    fifo_path: PathBuf,
    layers: Vec<ParticleLayer>,
    depth: ParticleLayerDepth,
    start_frame: u64,
    end_frame: u64,
    width: u32,
    height: u32,
    rate: RationalFps,
    scale: f64,
    cancel: Arc<AtomicBool>,
    handle: Option<JoinHandle<Result<(), String>>>,
}

#[cfg(unix)]
impl ParticleFifoSession {
    pub(crate) fn prepare(
        layers: &[ParticleLayer],
        depth: ParticleLayerDepth,
        width: u32,
        height: u32,
        rate: RationalFps,
        scale: f64,
    ) -> Result<Option<Self>, TimelineError> {
        let Some((start_frame, end_frame)) =
            particles_active_frame_span_rational(layers, depth, rate)
        else {
            return Ok(None);
        };
        let depth_tag = match depth {
            ParticleLayerDepth::Behind => "behind",
            ParticleLayerDepth::Front => "front",
        };
        let seq = PARTICLE_FIFO_COUNTER.fetch_add(1, Ordering::Relaxed);
        let fifo_dir = std::env::temp_dir().join(format!(
            "shitateya_particles_fifo_{depth_tag}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&fifo_dir).map_err(|err| {
            TimelineError::Export(format!(
                "パーティクル FIFO ディレクトリを作成できませんでした: {err}"
            ))
        })?;
        let fifo_path = fifo_dir.join(format!("particles_{depth_tag}.rgba"));
        create_particle_fifo(&fifo_path).map_err(TimelineError::Export)?;

        Ok(Some(Self {
            fifo_dir,
            fifo_path,
            layers: layers.to_vec(),
            depth,
            start_frame,
            end_frame,
            width,
            height,
            rate,
            scale,
            cancel: Arc::new(AtomicBool::new(false)),
            handle: None,
        }))
    }

    pub(crate) fn fifo_path(&self) -> &Path {
        &self.fifo_path
    }

    pub(crate) fn start_feeders(&mut self) {
        let fifo_path = self.fifo_path.clone();
        let layers = self.layers.clone();
        let depth = self.depth;
        let start_frame = self.start_frame;
        let end_frame = self.end_frame;
        let width = self.width;
        let height = self.height;
        let rate = self.rate;
        let scale = self.scale;
        let cancel = Arc::clone(&self.cancel);
        let handle = thread::spawn(move || {
            feed_particles_to_fifo(
                &fifo_path,
                &layers,
                depth,
                start_frame,
                end_frame,
                width,
                height,
                rate,
                scale,
                &cancel,
            )
        });
        self.handle = Some(handle);
    }

    pub(crate) fn finish(mut self, ffmpeg_succeeded: bool) -> Result<(), TimelineError> {
        self.cancel.store(true, Ordering::SeqCst);
        let _ = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.fifo_path);
        let mut first_error: Option<String> = None;
        if let Some(handle) = self.handle.take() {
            match handle.join() {
                Ok(Ok(())) => {}
                Ok(Err(err)) => first_error = Some(err),
                Err(_) => {
                    first_error = Some("パーティクル供給スレッドが異常終了しました".to_string());
                }
            }
        }
        if ffmpeg_succeeded {
            if let Some(err) = first_error {
                return Err(TimelineError::Export(err));
            }
        }
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for ParticleFifoSession {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        let _ = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.fifo_path);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        let _ = fs::remove_dir_all(&self.fifo_dir);
    }
}

#[cfg(unix)]
fn create_particle_fifo(path: &Path) -> Result<(), String> {
    let mkfifo_bin = if Path::new("/usr/bin/mkfifo").is_file() {
        "/usr/bin/mkfifo"
    } else {
        "mkfifo"
    };
    let output = Command::new(mkfifo_bin)
        .arg(path)
        .output()
        .map_err(|err| format!("mkfifo の起動に失敗しました: {err}"))?;
    if !output.status.success() {
        return Err(format!(
            "パーティクル FIFO の作成に失敗しました: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn feed_particles_to_fifo(
    fifo_path: &Path,
    layers: &[ParticleLayer],
    depth: ParticleLayerDepth,
    start_frame: u64,
    end_frame: u64,
    width: u32,
    height: u32,
    rate: RationalFps,
    scale: f64,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let frame_bytes = (width as usize) * (height as usize) * 4;
    let transparent_frame = vec![0u8; frame_bytes];

    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("パーティクル FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), fifo_file);

    // 末尾フレームまで確実に FFmpeg へ届けるため +1 余裕フレームも供給する。
    for frame_idx in start_frame..=end_frame {
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        let write_result = render_particle_layers_frame_rgba_rational(
            layers, depth, frame_idx, rate, width, height, scale,
        )
        .map_err(|err| err.to_string())?;
        let res = match write_result {
            Some(img) => writer.write_all(img.as_raw()),
            None => writer.write_all(&transparent_frame),
        };
        if let Err(err) = res {
            if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                return Ok(());
            }
            return Err(format!("パーティクル FIFO 書き込み失敗: {err}"));
        }
    }

    let _ = writer.flush();
    Ok(())
}
