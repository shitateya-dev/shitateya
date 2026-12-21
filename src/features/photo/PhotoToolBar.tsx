import { Crop, Hand, MousePointer2, Move, Pipette, Search, Type } from "lucide-react";
import type { PhotoToolId } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";

export interface PhotoToolBarProps {
  studio: StudioStateController;
}

const TOOL_GROUPS: {
  id: PhotoToolId;
  label: string;
  shortcut: string;
  icon: typeof MousePointer2;
  group: number;
}[] = [
  { id: "select", label: "選択ツール", shortcut: "V", icon: MousePointer2, group: 0 },
  { id: "move", label: "移動ツール", shortcut: "V", icon: Move, group: 0 },
  { id: "crop", label: "クロップ", shortcut: "C", icon: Crop, group: 0 },
  { id: "text", label: "テキスト", shortcut: "T", icon: Type, group: 1 },
  { id: "eyedropper", label: "スポイト", shortcut: "I", icon: Pipette, group: 1 },
  { id: "hand", label: "手のひら (パン)", shortcut: "H", icon: Hand, group: 2 },
  { id: "zoom", label: "ズーム", shortcut: "Z", icon: Search, group: 2 },
];

export function PhotoToolBar({ studio }: PhotoToolBarProps) {
  const widthClass = studio.density === "compact" ? "w-[36px]" : "w-[44px]";

  return (
    <aside
      aria-label="Photo ツールバー"
      className={`flex ${widthClass} shrink-0 flex-col items-center justify-between border-r border-[var(--border-default)] bg-[var(--bg-panel)] py-2`}
    >
      <div className="flex flex-col items-center gap-1">
        {TOOL_GROUPS.map((tool, index) => {
          const Icon = tool.icon;
          const prevGroup = index > 0 ? TOOL_GROUPS[index - 1].group : tool.group;
          const active = studio.activeTool === tool.id;
          return (
            <div key={tool.id} className="flex flex-col items-center">
              {prevGroup !== tool.group && (
                <div className="my-1 h-[1px] w-5 bg-[var(--border-default)]" />
              )}
              <button
                type="button"
                aria-label={`${tool.label} (${tool.shortcut})`}
                aria-pressed={active}
                title={`${tool.label} (${tool.shortcut})`}
                onClick={() => studio.setActiveTool(tool.id)}
                className={`flex h-[30px] w-[30px] items-center justify-center rounded-[3px] transition-colors ${
                  active
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-4 w-4" strokeWidth={1.6} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Bottom FG / BG Color Swatches */}
      <div title="前景色 / 背景色スウォッチ" className="relative mb-1 h-7 w-7 shrink-0">
        <span className="absolute bottom-0 right-0 h-4 w-4 rounded-[2px] border border-[var(--border-default)] bg-[#141518]" />
        <span className="absolute left-0 top-0 h-4 w-4 rounded-[2px] border border-[var(--text-secondary)] bg-[#e6e8ec]" />
      </div>
    </aside>
  );
}
