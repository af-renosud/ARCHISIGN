import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, Lock, GripVertical, CheckCircle2 } from "lucide-react";
import { FIELD_ICONS, FIELD_COLORS, RESIZE_HANDLES, type EditorEnvelope, type IndexedField, type FieldType, type SignaturePlacementMode, type EditorMode, type ResizeHandle } from "./fieldEditorConfig";

interface FieldEditorCanvasProps {
  goToRailPage: (page: number) => void;
  currentPage: number;
  totalPages: number;
  canvasScrollRef: React.RefObject<HTMLDivElement>;
  handleCanvasBgClick: (e: React.MouseEvent) => void;
  handleCanvasScroll: () => void;
  visiblePages: number[];
  fieldsOnPage: (page: number) => IndexedField[];
  isPageLocked: (page: number) => boolean;
  editorMode: EditorMode;
  maxUnlockedPage: number;
  pageRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  pageSummary: (page: number) => { counts: Record<FieldType, number>; completeForSelected: boolean; total: number; };
  aspectFor: (pageNum: number) => number;
  envelope: EditorEnvelope;
  overlayRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  draggingField: number | null;
  handleMouseMove: (e: React.MouseEvent, page: number) => void;
  handleMouseUp: () => void;
  setSelectedFieldIndex: React.Dispatch<React.SetStateAction<number | null>>;
  placementMode: SignaturePlacementMode;
  selectedFieldIndex: number | null;
  handleMouseDown: (e: React.MouseEvent, index: number) => void;
  signerName: (signerId: number) => string;
  handleResizeMouseDown: (e: React.MouseEvent, index: number, handle: ResizeHandle) => void;
  setConfirmPageOpen: React.Dispatch<React.SetStateAction<number | null>>;
}

/**
 * Page navigation bar and the scrolling canvas with field overlays, resize handles and guided-mode prompts.
 * Moved word for word from pages/envelope-field-editor.tsx; all state stays
 * in the page and arrives through props with the same names.
 */
export function FieldEditorCanvas({
  goToRailPage,
  currentPage,
  totalPages,
  canvasScrollRef,
  handleCanvasBgClick,
  handleCanvasScroll,
  visiblePages,
  fieldsOnPage,
  isPageLocked,
  editorMode,
  maxUnlockedPage,
  pageRefs,
  pageSummary,
  aspectFor,
  envelope,
  overlayRefs,
  draggingField,
  handleMouseMove,
  handleMouseUp,
  setSelectedFieldIndex,
  placementMode,
  selectedFieldIndex,
  handleMouseDown,
  signerName,
  handleResizeMouseDown,
  setConfirmPageOpen,
}: FieldEditorCanvasProps) {
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b bg-background flex-shrink-0">
        <Button
          variant="outline"
          size="sm"
          onClick={() => goToRailPage(Math.max(1, currentPage - 1))}
          disabled={currentPage <= 1}
          data-testid="button-prev-page"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="text-sm text-muted-foreground" data-testid="text-page-indicator">
          Page {currentPage} of {totalPages}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => goToRailPage(Math.min(totalPages, currentPage + 1))}
          disabled={currentPage >= totalPages}
          data-testid="button-next-page"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div
        ref={canvasScrollRef}
        className="flex-1 overflow-auto p-4 bg-muted/20"
        onClick={handleCanvasBgClick}
        onScroll={handleCanvasScroll}
        data-testid="canvas-scroll"
      >
        <div className="mx-auto flex flex-col gap-6" style={{ maxWidth: "800px" }}>
          {visiblePages.map((pageNum) => {
            const onPage = fieldsOnPage(pageNum);
            const isActive = pageNum === currentPage;
            const locked = isPageLocked(pageNum);
            const isFrontier =
              editorMode === "guided" && pageNum === maxUnlockedPage && maxUnlockedPage < totalPages;
            return (
              <div
                key={pageNum}
                ref={(el) => {
                  if (el) {
                    pageRefs.current.set(pageNum, el);
                    (el as HTMLDivElement).dataset.page = String(pageNum);
                  } else {
                    pageRefs.current.delete(pageNum);
                  }
                }}
                data-testid={`page-frame-${pageNum}`}
                data-locked={locked ? "true" : "false"}
                className="space-y-1"
              >
                <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
                  <span className="font-medium flex items-center gap-1.5" data-testid={`label-page-frame-${pageNum}`}>
                    Page {pageNum}
                    {locked && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                        <Lock className="h-3 w-3" /> locked
                      </span>
                    )}
                  </span>
                  {pageSummary(pageNum).total > 0 && (
                    <span>{pageSummary(pageNum).total} field{pageSummary(pageNum).total === 1 ? "" : "s"}</span>
                  )}
                </div>
                <div
                  className={`relative bg-white dark:bg-gray-900 rounded-lg shadow-sm border-2 transition-colors ${
                    isActive ? "border-primary" : "border-transparent"
                  } ${locked ? "opacity-60" : ""}`}
                  style={{ aspectRatio: aspectFor(pageNum) }}
                >
                  {envelope.originalPdfUrl ? (
                    <iframe
                      src={`${envelope.originalPdfUrl}#page=${pageNum}&toolbar=0&navpanes=0&scrollbar=0`}
                      className="w-full h-full border-0 rounded-lg pointer-events-none"
                      title={`Document page ${pageNum}`}
                      data-testid={`pdf-preview-${pageNum}`}
                    />
                  ) : (
                    <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                      No PDF uploaded
                    </div>
                  )}

                  <div
                    ref={(el) => {
                      if (el) overlayRefs.current.set(pageNum, el);
                      else overlayRefs.current.delete(pageNum);
                    }}
                    className="absolute inset-0 rounded-lg"
                    style={{
                      cursor: locked
                        ? "not-allowed"
                        : draggingField !== null
                          ? "grabbing"
                          : "default",
                      pointerEvents: locked ? "none" : "auto",
                    }}
                    onMouseMove={(e) => handleMouseMove(e, pageNum)}
                    onMouseUp={handleMouseUp}
                    onMouseLeave={handleMouseUp}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setSelectedFieldIndex(null);
                    }}
                    data-testid={`field-overlay-${pageNum}`}
                  >
                    {placementMode === "fixed_bottom_centre" && pageNum === totalPages && (
                      <div
                        className="absolute border-2 border-dashed border-red-500 bg-red-50/40 dark:bg-red-950/20 rounded flex items-center justify-center text-[10px] font-medium text-red-700 dark:text-red-300 pointer-events-none"
                        style={{
                          left: "37.5%",
                          width: "25%",
                          bottom: "3%",
                          height: "10%",
                        }}
                        data-testid="preview-locked-signature"
                      >
                        <Lock className="h-3 w-3 mr-1" /> Locked signature
                      </div>
                    )}
                    {onPage.map((f) => {
                      const Icon = FIELD_ICONS[f.type];
                      const isSelected = selectedFieldIndex === f.index;
                      return (
                        <div
                          key={f.index}
                          className={`absolute border-2 rounded flex items-center justify-center gap-1 text-[10px] font-medium select-none ${FIELD_COLORS[f.type]} ${
                            draggingField === f.index
                              ? "opacity-80 shadow-lg ring-2 ring-primary"
                              : isSelected
                                ? "ring-2 ring-primary ring-offset-1 shadow-md"
                                : "hover:shadow-md"
                          }`}
                          style={{
                            left: `${f.xPos * 100}%`,
                            top: `${f.yPos * 100}%`,
                            width: `${f.width * 100}%`,
                            height: `${f.height * 100}%`,
                            cursor: draggingField === f.index ? "grabbing" : "grab",
                          }}
                          onMouseDown={(e) => handleMouseDown(e, f.index)}
                          data-testid={
                            isSelected
                              ? `field-overlay-selected-${f.index}`
                              : `field-${f.type}-${f.index}`
                          }
                          data-field-type={f.type}
                          data-field-index={f.index}
                        >
                          <GripVertical className="h-3 w-3 opacity-40" />
                          <Icon className="h-3 w-3" />
                          <span className="truncate max-w-[160px]">
                            {f.type === "text" ? (f.value || "Fixed text") : signerName(f.signerId)}
                          </span>
                          {isSelected && !locked &&
                            RESIZE_HANDLES.map((rh) => (
                              <div
                                key={rh.handle}
                                className="absolute h-2.5 w-2.5 rounded-sm border border-primary bg-background shadow"
                                style={{ ...rh.style, cursor: rh.cursor }}
                                onMouseDown={(ev) => handleResizeMouseDown(ev, f.index, rh.handle)}
                                data-testid={`resize-handle-${rh.handle}-${f.index}`}
                              />
                            ))}
                        </div>
                      );
                    })}
                  </div>

                  {locked && (
                    <div
                      className="absolute inset-0 flex items-center justify-center pointer-events-none"
                      data-testid={`page-lock-veil-${pageNum}`}
                    >
                      <div className="bg-background/90 border rounded-md px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 shadow">
                        <Lock className="h-3 w-3" />
                        Confirm earlier pages to unlock
                      </div>
                    </div>
                  )}
                </div>

                {isFrontier && (
                  <div
                    className="mt-3 rounded-lg border-2 border-dashed border-primary/40 bg-primary/5 p-4 text-center space-y-2"
                    data-testid="guided-next-prompt"
                  >
                    <p className="text-sm font-semibold">
                      Page {maxUnlockedPage} is your current working page.
                    </p>
                    <p className="text-xs text-muted-foreground max-w-md mx-auto">
                      Confirm it complete to unlock page {maxUnlockedPage + 1} for editing.
                    </p>
                    <Button
                      onClick={() => setConfirmPageOpen(maxUnlockedPage)}
                      data-testid="button-confirm-page-complete"
                    >
                      <CheckCircle2 className="h-4 w-4 mr-2" />
                      Page {maxUnlockedPage} complete — continue to page {maxUnlockedPage + 1}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}

          {editorMode === "guided" && maxUnlockedPage >= totalPages && (
            <div
              className="rounded-lg border-2 border-dashed border-green-500/40 bg-green-50/40 dark:bg-green-950/20 p-4 text-center"
              data-testid="guided-all-unlocked"
            >
              <p className="text-sm font-medium text-green-700 dark:text-green-400">
                All pages unlocked. Review the per-signer checklist on the left, then save.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
