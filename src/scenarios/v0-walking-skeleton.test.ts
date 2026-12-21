import { describe, expect, it } from "vitest";
import type {
  AudioMixPresetDto,
  CreateProjectInput,
  ProjectSnapshotDto,
  WorkspaceModeDto,
} from "../generated/bindings";

describe("v0 Walking Skeleton IPC & Workspace Scenario", () => {
  it("models Photo -> Timeline workspace switch and FullMix/MusicOnly presets with generated IPC types", () => {
    const createInput: CreateProjectInput = {
      name: "Autumn Memories",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#16171a",
      },
    };

    const snapshot: ProjectSnapshotDto = {
      id: "proj_0001",
      name: createInput.name,
      revision: 1,
      createdAt: "2026-12-21T07:30:00Z",
      updatedAt: "2026-12-21T07:30:00Z",
      canvas: createInput.canvas,
      crop: null,
      masterAdjustment: {
        exposure: 0,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        sharpness: 0,
        vignette: 0,
      },
      layers: [],
      activeWorkspace: "photo",
      canUndo: false,
      canRedo: false,
      previewUri: "shitateya-media://localhost/preview/proj_0001/1",
    };

    const workspaces: WorkspaceModeDto[] = ["photo", "timeline"];
    const presets: AudioMixPresetDto[] = ["full_mix", "music_only", "voice_only"];

    expect(snapshot.previewUri).toContain("shitateya-media://");
    expect(workspaces).toContain(snapshot.activeWorkspace);
    expect(presets).toEqual(["full_mix", "music_only", "voice_only"]);
  });
});
