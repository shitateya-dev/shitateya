import { Maximize2, Minus, Plus } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { renderPhotoProjectToCanvas } from "../../app/canvasRenderer";
import type { StudioStateController } from "../../app/useStudioState";

export interface PhotoViewportProps {
  studio: StudioStateController;
}

const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4];

export function PhotoViewport({ studio }: PhotoViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );
  const [containerSize, setContainerSize] = useState({ width: 960, height: 600 });

  const project = studio.project;
  const hasProject = Boolean(project);
  const setHistogram = studio.setHistogram;

  useEffect(() => {
    if (!hasProject) return;
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({
          width: Math.max(240, rect.width),
          height: Math.max(200, rect.height),
        });
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setContainerSize({ width: Math.max(240, rect.width), height: Math.max(200, rect.height) });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasProject]);

  // Render live composite canvas & compute RGB histogram
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !project) return;
    const aspect = project.canvas.width / Math.max(1, project.canvas.height);
    const renderW = aspect >= 1 ? 640 : Math.round(640 * aspect);
    const renderH = aspect >= 1 ? Math.round(640 / aspect) : 640;
    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }
    const hist = renderPhotoProjectToCanvas(
      canvas,
      project,
      studio.loadedImages,
      studio.compareBefore,
    );
    if (hist) {
      setHistogram(hist);
    }
  }, [project, studio.compareBefore, studio.loadedImages, setHistogram]);

  if (!project) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--bg-canvas)] text-[12px] text-[var(--text-muted)]">
        キャンバスを初期化しています...
      </div>
    );
  }

  // Compute display size based on fitMode or explicit zoom
  const availW = Math.max(240, containerSize.width - (studio.showRulers ? 72 : 54));
  const availH = Math.max(180, containerSize.height - (studio.showRulers ? 76 : 58));
  const fitScale = Math.min(
    availW / Math.max(1, project.canvas.width),
    availH / Math.max(1, project.canvas.height),
  );
  const effectiveScale = studio.fitMode ? fitScale : fitScale * studio.zoom;
  const displayW = Math.round(project.canvas.width * effectiveScale);
  const displayH = Math.round(project.canvas.height * effectiveScale);

  const cropBox = project.crop
    ? {
        leftPct: (project.crop.x / project.canvas.width) * 100,
        topPct: (project.crop.y / project.canvas.height) * 100,
        widthPct: (project.crop.width / project.canvas.width) * 100,
        heightPct: (project.crop.height / project.canvas.height) * 100,
      }
    : null;

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (studio.activeTool === "hand") {
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: panOffset.x,
        origY: panOffset.y,
      };
    } else if (studio.activeTool === "zoom") {
      if (e.altKey) studio.zoomOut();
      else studio.zoomIn();
    }
  };

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      setPanOffset({
        x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
        y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
      });
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      const docX = Math.round(nx * project.canvas.width);
      const docY = Math.round(ny * project.canvas.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const px = Math.min(canvas.width - 1, Math.max(0, Math.floor(nx * canvas.width)));
        const py = Math.min(canvas.height - 1, Math.max(0, Math.floor(ny * canvas.height)));
        const data = ctx.getImageData(px, py, 1, 1).data;
        studio.setCursorInfo({
          x: docX,
          y: docY,
          rgba: [data[0], data[1], data[2], data[3]],
        });
      }
    }
  };

  const handleMouseUp = () => {
    dragRef.current = null;
  };

  const cursorStyle =
    studio.activeTool === "hand"
      ? "cursor-grab"
      : studio.activeTool === "zoom"
        ? "cursor-zoom-in"
        : studio.activeTool === "crop"
          ? "cursor-crosshair"
          : "cursor-default";

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label="Photo 編集ビューポート"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      className={`relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-[var(--bg-canvas)] ${cursorStyle}`}
    >
      {/* Top & Left 18px Pixel Rulers */}
      {studio.showRulers && (
        <>
          <div className="pointer-events-none absolute left-[18px] right-0 top-0 z-10 flex h-[18px] items-end justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 text-[9px] text-[var(--text-muted)] tabular-nums">
            <span>0</span>
            <span>{Math.round(project.canvas.width * 0.25)}</span>
            <span>{Math.round(project.canvas.width * 0.5)}</span>
            <span>{Math.round(project.canvas.width * 0.75)}</span>
            <span>{project.canvas.width}px</span>
          </div>
          <div className="pointer-events-none absolute bottom-0 left-0 top-[18px] z-10 flex w-[18px] flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] py-4 text-[9px] text-[var(--text-muted)] tabular-nums">
            <span>0</span>
            <span>{Math.round(project.canvas.height * 0.5)}</span>
            <span>{project.canvas.height}</span>
          </div>
          <div className="pointer-events-none absolute left-0 top-0 z-20 h-[18px] w-[18px] border-b border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
        </>
      )}

      {/* Document Stage with Checkerboard Transparency */}
      <div
        className="checkerboard-bg relative border border-[var(--border-default)] shadow-md"
        style={{
          width: `${displayW}px`,
          height: `${displayH}px`,
          transform: `translate(${panOffset.x}px, ${panOffset.y}px)`,
        }}
      >
        {studio.clientMode === "tauri" ? (
          <>
            <img
              src={project.previewUri}
              alt={project.name}
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
            <canvas
              ref={canvasRef}
              className="h-full w-full"
              aria-label="Photo プレビューキャンバス"
            />
          </>
        ) : (
          <canvas
            ref={canvasRef}
            className="block h-full w-full"
            aria-label="Photo プレビューキャンバス"
          />
        )}

        {/* Before / After badge */}
        {studio.compareBefore && (
          <div className="pointer-events-none absolute left-2 top-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]/85 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)]">
            補正前 (Original)
          </div>
        )}

        {/* Safe Guides Overlay */}
        {studio.showSafeGuides && (
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute inset-[5%] border border-dashed border-[#4b8df8]/60" />
            <div className="absolute inset-[10%] border border-dashed border-[#d9a441]/60" />
            <div className="absolute inset-y-0 left-1/3 w-[1px] bg-white/20" />
            <div className="absolute inset-y-0 left-2/3 w-[1px] bg-white/20" />
            <div className="absolute inset-x-0 top-1/3 h-[1px] bg-white/20" />
            <div className="absolute inset-x-0 top-2/3 h-[1px] bg-white/20" />
          </div>
        )}

        {/* Crop Frame Overlay */}
        {(studio.activeTool === "crop" || cropBox) && (
          <div className="pointer-events-none absolute inset-0">
            <div
              className="absolute border border-[var(--accent-focus)]"
              style={{
                left: `${cropBox?.leftPct ?? 8}%`,
                top: `${cropBox?.topPct ?? 8}%`,
                width: `${cropBox?.widthPct ?? 84}%`,
                height: `${cropBox?.heightPct ?? 84}%`,
                boxShadow: "0 0 0 9999px rgba(20, 21, 24, 0.56)",
              }}
            >
              {/* Rule of thirds */}
              <div className="absolute inset-y-0 left-1/3 w-[1px] bg-white/35" />
              <div className="absolute inset-y-0 left-2/3 w-[1px] bg-white/35" />
              <div className="absolute inset-x-0 top-1/3 h-[1px] bg-white/35" />
              <div className="absolute inset-x-0 top-2/3 h-[1px] bg-white/35" />
              {/* 4 corner handles */}
              <span className="absolute -left-1 -top-1 h-2.5 w-2.5 border-l-2 border-t-2 border-white" />
              <span className="absolute -right-1 -top-1 h-2.5 w-2.5 border-r-2 border-t-2 border-white" />
              <span className="absolute -bottom-1 -left-1 h-2.5 w-2.5 border-b-2 border-l-2 border-white" />
              <span className="absolute -bottom-1 -right-1 h-2.5 w-2.5 border-b-2 border-r-2 border-white" />
            </div>
          </div>
        )}
      </div>

      {/* Bottom-Right Compact Zoom Control */}
      <div className="absolute bottom-2.5 right-2.5 z-20 flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px] tabular-nums">
        <button
          type="button"
          onClick={studio.zoomOut}
          title="縮小 (-)"
          aria-label="ズーム縮小"
          className="flex h-full w-6 items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Minus className="h-3 w-3" />
        </button>
        <select
          aria-label="ズーム倍率"
          value={studio.fitMode ? "fit" : String(studio.zoom)}
          onChange={(e) => {
            if (e.target.value === "fit") {
              setPanOffset({ x: 0, y: 0 });
              studio.zoomFit();
            } else {
              studio.setZoom(Number(e.target.value));
            }
          }}
          className="h-full border-x border-[var(--border-subtle)] bg-transparent px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
        >
          <option value="fit" className="bg-[var(--bg-surface)]">
            Fit ({Math.round(effectiveScale * 100)}%)
          </option>
          {ZOOM_PRESETS.map((z) => (
            <option key={z} value={String(z)} className="bg-[var(--bg-surface)]">
              {Math.round(z * 100)}%
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={studio.zoomIn}
          title="拡大 (+)"
          aria-label="ズーム拡大"
          className="flex h-full w-6 items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Plus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => {
            setPanOffset({ x: 0, y: 0 });
            studio.zoomFit();
          }}
          title="画面にフィット (Cmd/Ctrl+0)"
          className="flex h-full items-center gap-1 border-l border-[var(--border-subtle)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Maximize2 className="h-3 w-3" />
          <span>Fit</span>
        </button>
      </div>
    </div>
  );
}
