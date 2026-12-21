import { AlertTriangle } from "lucide-react";
import {
  buildFontWarningMessagesJa,
  type FontResolutionDiagnostic,
  hasFontDiagnosticWarnings,
} from "./fontDiagnostics";

export interface FontWarningBannerProps {
  readonly diagnostic: FontResolutionDiagnostic | null | undefined;
  readonly scope: "photo" | "subtitle";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export function FontWarningBanner({
  diagnostic,
  scope,
  actionLabel,
  onAction,
}: FontWarningBannerProps) {
  if (!hasFontDiagnosticWarnings(diagnostic) || !diagnostic) {
    return null;
  }

  const messages =
    diagnostic.warnings.length > 0 ? diagnostic.warnings : buildFontWarningMessagesJa(diagnostic);

  if (messages.length === 0) {
    return null;
  }

  return (
    <div
      role="alert"
      data-testid="font-warning-banner"
      data-font-warning-scope={scope}
      data-font-fell-back={diagnostic.fellBack ? "true" : "false"}
      data-font-missing-glyphs={String(diagnostic.missingGlyphs.length)}
      className="flex items-start gap-1.5 rounded-[3px] border border-amber-500/45 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-snug text-amber-200"
    >
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
      <div className="min-w-0 flex-1 space-y-1">
        {messages.map((message) => (
          <p key={message} className="break-words">
            {message}
          </p>
        ))}
        {actionLabel && onAction && (
          <button
            type="button"
            data-testid="font-warning-action-btn"
            onClick={onAction}
            className="inline-flex shrink-0 items-center rounded-[2px] border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-100 hover:bg-amber-500/25"
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}
