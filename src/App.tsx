import {
  Clapperboard,
  Crop,
  Film,
  Image as ImageIcon,
  Layers,
  Sliders,
  Terminal,
  Volume2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  type AppInfoDto,
  type AudioMixPresetDto,
  commands,
  type ProjectSnapshotDto,
  type WorkspaceModeDto,
} from "./generated/bindings";

export interface StudioBridge {
  getAppInfo(): Promise<AppInfoDto>;
  createStarterProject(name: string): Promise<ProjectSnapshotDto>;
  switchWorkspace(projectId: string, workspace: WorkspaceModeDto): Promise<ProjectSnapshotDto>;
}

const DEFAULT_FALLBACK_INFO: AppInfoDto = {
  name: "Shitateya",
  version: "0.0.1",
  mediaProtocolScheme: "shitateya-media",
  workspaces: ["photo", "timeline"],
};

export const tauriStudioBridge: StudioBridge = {
  async getAppInfo() {
    try {
      return await commands.getAppInfo();
    } catch {
      return DEFAULT_FALLBACK_INFO;
    }
  },
  async createStarterProject(name: string) {
    return commands.createProject({
      name,
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#16171a",
      },
    });
  },
  async switchWorkspace(projectId: string, workspace: WorkspaceModeDto) {
    return commands.setWorkspace({ projectId, workspace });
  },
};

export interface AppProps {
  bridge?: StudioBridge;
}

export function App({ bridge = tauriStudioBridge }: AppProps) {
  const [appInfo, setAppInfo] = useState<AppInfoDto>(DEFAULT_FALLBACK_INFO);
  const [workspace, setWorkspace] = useState<WorkspaceModeDto>("photo");
  const [mixPreset, setMixPreset] = useState<AudioMixPresetDto>("full_mix");
  const [project, setProject] = useState<ProjectSnapshotDto | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>("Ready — v0 Walking Skeleton");

  useEffect(() => {
    let cancelled = false;
    bridge.getAppInfo().then((info) => {
      if (!cancelled) {
        setAppInfo(info);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const handleCreateStarter = async () => {
    try {
      const created = await bridge.createStarterProject("Untitled Studio Project");
      setProject(created);
      setWorkspace(created.activeWorkspace);
      setStatusMessage(
        `Project ${created.id} (${created.canvas.width}x${created.canvas.height} @ ${created.canvas.fps}fps)`,
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Failed to create project");
    }
  };

  const handleWorkspaceChange = async (next: WorkspaceModeDto) => {
    setWorkspace(next);
    if (!project) {
      return;
    }
    try {
      const updated = await bridge.switchWorkspace(project.id, next);
      setProject(updated);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Workspace switch failed");
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--st-bg-canvas)] text-[var(--st-fg-primary)]">
      <header className="flex h-11 items-center justify-between border-b border-[var(--st-border)] bg-[var(--st-bg-panel)] px-3 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold tracking-wide text-sm">{appInfo.name}</span>
          <span className="rounded bg-[var(--st-bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--st-fg-muted)]">
            v{appInfo.version}
          </span>
          <div
            className="ml-2 flex rounded border border-[var(--st-border)] bg-[var(--st-bg-canvas)] p-0.5"
            role="tablist"
            aria-label="Workspace selector"
          >
            <button
              type="button"
              role="tab"
              aria-selected={workspace === "photo"}
              onClick={() => void handleWorkspaceChange("photo")}
              className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium ${
                workspace === "photo"
                  ? "bg-[var(--st-bg-elevated)] text-[var(--st-fg-primary)]"
                  : "text-[var(--st-fg-muted)] hover:text-[var(--st-fg-primary)]"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Photo / Composite
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspace === "timeline"}
              onClick={() => void handleWorkspaceChange("timeline")}
              className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium ${
                workspace === "timeline"
                  ? "bg-[var(--st-bg-elevated)] text-[var(--st-fg-primary)]"
                  : "text-[var(--st-fg-muted)] hover:text-[var(--st-fg-primary)]"
              }`}
            >
              <Film className="h-3.5 w-3.5" />
              Timeline / Edit
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCreateStarter()}
            className="rounded border border-[var(--st-border)] bg-[var(--st-bg-elevated)] px-2.5 py-1 text-xs font-medium hover:border-[var(--st-accent)]"
          >
            New Project
          </button>
          <span className="flex items-center gap-1 text-[11px] text-[var(--st-fg-muted)]">
            <Terminal className="h-3.5 w-3.5 text-[var(--st-accent)]" />
            MCP / CLI Live Sync Ready
          </span>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-12 flex-col items-center gap-3 border-r border-[var(--st-border)] bg-[var(--st-bg-panel)] py-3 text-[var(--st-fg-muted)]">
          <ImageIcon className="h-4 w-4" aria-label="Composite tool" />
          <Crop className="h-4 w-4" aria-label="Crop tool" />
          <Sliders className="h-4 w-4" aria-label="Color grading tool" />
          <Clapperboard className="h-4 w-4" aria-label="Timeline tool" />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <section className="flex flex-1 items-center justify-center p-6">
            <div className="flex flex-col items-center gap-2 rounded border border-dashed border-[var(--st-border)] bg-[var(--st-bg-panel)] px-8 py-6 text-center">
              <p className="text-sm font-medium">
                {project ? project.name : "Non-Destructive Canvas Viewport"}
              </p>
              <p className="font-mono text-xs text-[var(--st-fg-muted)]">
                {project
                  ? `${project.canvas.width}x${project.canvas.height} · ${project.canvas.fps}fps · rev ${project.revision}`
                  : "1920x1080 · Linear f32 Pipeline · Binary Media Protocol"}
              </p>
              <p className="text-xs text-[var(--st-fg-muted)]">{statusMessage}</p>
            </div>
          </section>

          {workspace === "timeline" && (
            <section className="h-44 border-t border-[var(--st-border)] bg-[var(--st-bg-panel)] px-4 py-2.5">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--st-fg-primary)]">
                  Multi-Track Timeline (Video / Lyrics / BGM / Ambient / SFX)
                </span>
                <div className="flex items-center gap-1.5">
                  <Volume2 className="h-3.5 w-3.5 text-[var(--st-fg-muted)]" />
                  {(["full_mix", "music_only", "voice_only"] as AudioMixPresetDto[]).map(
                    (preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setMixPreset(preset)}
                        className={`rounded px-2 py-0.5 text-[11px] ${
                          mixPreset === preset
                            ? "bg-[var(--st-accent)] text-[#16171a] font-semibold"
                            : "bg-[var(--st-bg-elevated)] text-[var(--st-fg-muted)]"
                        }`}
                      >
                        {preset}
                      </button>
                    ),
                  )}
                </div>
              </div>
              <div className="grid gap-1 text-[11px] text-[var(--st-fg-muted)]">
                <div className="rounded bg-[var(--st-bg-canvas)] px-2 py-1">
                  V1 Main · V2 Overlay / PiP
                </div>
                <div className="rounded bg-[var(--st-bg-canvas)] px-2 py-1">
                  Lyrics / Subtitles Track
                </div>
                <div className="rounded bg-[var(--st-bg-canvas)] px-2 py-1">
                  BGM · Ambient / Voice (Ducking) · SFX
                </div>
              </div>
            </section>
          )}
        </main>

        <aside className="flex w-64 flex-col border-l border-[var(--st-border)] bg-[var(--st-bg-panel)] p-3 text-xs">
          <div className="mb-2 flex items-center gap-1.5 font-medium">
            <Layers className="h-3.5 w-3.5 text-[var(--st-fg-muted)]" />
            <span>Layers &amp; Inspector</span>
          </div>
          <p className="text-[11px] text-[var(--st-fg-muted)]">
            {project
              ? `${project.layers.length} layer(s) · Undo: ${project.canUndo ? "available" : "none"}`
              : "Create or open a project to inspect layers, adjustments, and crop settings."}
          </p>
        </aside>
      </div>
    </div>
  );
}
