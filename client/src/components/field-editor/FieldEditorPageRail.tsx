import { FIELD_DOT_COLORS, type FieldType, type EditorEnvelope, type SignaturePlacementMode } from "./fieldEditorConfig";
import { Check, Lock } from "lucide-react";

interface FieldEditorPageRailProps {
  totalPages: number;
  pageSummary: (page: number) => { counts: Record<FieldType, number>; completeForSelected: boolean; total: number; };
  isPageLocked: (page: number) => boolean;
  currentPage: number;
  placementMode: SignaturePlacementMode;
  goToRailPage: (page: number) => void;
  aspectFor: (pageNum: number) => number;
  envelope: EditorEnvelope;
}

/**
 * Page thumbnail rail with field dots, completion ticks and lock markers.
 * Moved word for word from pages/envelope-field-editor.tsx; all state stays
 * in the page and arrives through props with the same names.
 */
export function FieldEditorPageRail({
  totalPages,
  pageSummary,
  isPageLocked,
  currentPage,
  placementMode,
  goToRailPage,
  aspectFor,
  envelope,
}: FieldEditorPageRailProps) {
  return (
    <div
      className="w-24 border-r bg-muted/20 overflow-y-auto flex-shrink-0 py-3 px-2 flex flex-col gap-2"
      data-testid="page-rail"
    >
      {Array.from({ length: totalPages }, (_, i) => {
        const pageNum = i + 1;
        const summary = pageSummary(pageNum);
        const locked = isPageLocked(pageNum);
        const isActive = pageNum === currentPage;
        const isLastPageWithLockedSig =
          pageNum === totalPages && placementMode === "fixed_bottom_centre";
        return (
          <button
            key={pageNum}
            type="button"
            onClick={() => goToRailPage(pageNum)}
            style={{ aspectRatio: aspectFor(pageNum) }}
            className={`relative w-full rounded border-2 transition-all overflow-hidden ${
              isActive
                ? "border-primary shadow"
                : locked
                  ? "border-dashed border-muted-foreground/30 opacity-60"
                  : "border-muted-foreground/20 hover:border-primary/50"
            } bg-white dark:bg-gray-900`}
            data-testid={`button-page-rail-${pageNum}`}
          >
            {envelope.originalPdfUrl ? (
              <iframe
                src={`${envelope.originalPdfUrl}#page=${pageNum}&toolbar=0&navpanes=0&scrollbar=0&view=FitH`}
                className="absolute inset-0 w-full h-full border-0 pointer-events-none"
                title={`Thumbnail page ${pageNum}`}
                data-testid={`rail-thumbnail-${pageNum}`}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-[10px] text-muted-foreground/60">
                No PDF
              </div>
            )}
            <div className="absolute inset-0 bg-background/40 dark:bg-background/30 pointer-events-none" />
            <span className="absolute bottom-1 left-1 text-[10px] font-semibold bg-background/90 px-1 rounded">
              P{pageNum}
            </span>
            <div className="absolute bottom-1 right-1 flex gap-0.5">
              {(["signature", "initial", "date"] as FieldType[]).map((t) =>
                summary.counts[t] > 0 ? (
                  <span key={t} className={`h-1.5 w-1.5 rounded-full ${FIELD_DOT_COLORS[t]} ring-1 ring-background`} />
                ) : null
              )}
            </div>
            {isLastPageWithLockedSig && (
              <span
                className="absolute left-1/4 right-1/4 bottom-4 h-2 rounded-sm bg-green-500/40 border border-green-600/60 pointer-events-none"
                data-testid={`rail-locked-sig-ghost-${pageNum}`}
                title="Signature will be stamped here"
              />
            )}
            {summary.completeForSelected && (
              <Check className="h-3.5 w-3.5 text-green-600 absolute top-1 right-1 bg-background rounded-full" data-testid={`rail-complete-${pageNum}`} />
            )}
            {locked && (
              <Lock className="h-3 w-3 text-muted-foreground/70 absolute top-1 left-1 bg-background/90 rounded" />
            )}
          </button>
        );
      })}
    </div>
  );
}
