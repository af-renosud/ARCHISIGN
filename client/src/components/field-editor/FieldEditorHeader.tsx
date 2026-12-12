import { Button } from "@/components/ui/button";
import { ArrowLeft, Save, CheckCircle2, SendHorizonal, AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { EditorEnvelope, FieldType, EditorMode, PlacementReason } from "./fieldEditorConfig";
import type { UseMutationResult } from "@tanstack/react-query";

interface FieldEditorHeaderProps {
  navigate: (to: string) => void;
  id: string;
  envelope: EditorEnvelope;
  currentPage: number;
  totalPages: number;
  selectedSignerId: number | null;
  signerName: (signerId: number) => string;
  pageSummary: (page: number) => { counts: Record<FieldType, number>; completeForSelected: boolean; total: number; };
  editorMode: EditorMode;
  handleSaveClick: (intent?: "save" | "send") => void;
  saveMutation: UseMutationResult<void, Error, void, unknown>;
  saveAndSendMutation: UseMutationResult<void, Error, string, unknown>;
  isArchidocPlacement: boolean;
  placementNeedsReview: boolean;
  approvePlacementMutation: UseMutationResult<unknown, Error, void, unknown>;
  placementReasons: PlacementReason[];
}

/**
 * Top bar (title, mode badge, Save / Approve / Send) and the ArchiDoc placement-review banner.
 * Moved word for word from pages/envelope-field-editor.tsx; all state stays
 * in the page and arrives through props with the same names.
 */
export function FieldEditorHeader({
  navigate,
  id,
  envelope,
  currentPage,
  totalPages,
  selectedSignerId,
  signerName,
  pageSummary,
  editorMode,
  handleSaveClick,
  saveMutation,
  saveAndSendMutation,
  isArchidocPlacement,
  placementNeedsReview,
  approvePlacementMutation,
  placementReasons,
}: FieldEditorHeaderProps) {
  return (
    <>
      <div className="border-b bg-background px-4 py-3 flex items-center justify-between gap-3 flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Button variant="ghost" size="sm" onClick={() => navigate(`/envelopes/${id}`)} data-testid="button-back">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold truncate" data-testid="text-editor-title">
              Place Fields — {envelope.subject}
            </h1>
            <p className="text-xs text-muted-foreground">
              Page {currentPage} of {totalPages}
              {selectedSignerId != null && ` — ${signerName(selectedSignerId)}`}
              {(() => {
                const c = pageSummary(currentPage).counts;
                return ` — ${c.signature} sig, ${c.initial} init, ${c.date} date`;
              })()}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <Badge
            variant={editorMode === "guided" ? "default" : "secondary"}
            className="hidden sm:inline-flex"
            data-testid="badge-editor-mode"
          >
            {editorMode === "guided" ? "Guided" : "Free"} mode
          </Badge>
          <Button
            variant="outline"
            onClick={() => handleSaveClick("save")}
            disabled={saveMutation.isPending || saveAndSendMutation.isPending}
            data-testid="button-save-fields"
          >
            <Save className="h-4 w-4 mr-2" />
            {saveMutation.isPending ? "Saving..." : "Save Fields"}
          </Button>
          {isArchidocPlacement && placementNeedsReview && (
            <Button
              onClick={() => approvePlacementMutation.mutate()}
              disabled={saveMutation.isPending || saveAndSendMutation.isPending || approvePlacementMutation.isPending}
              data-testid="button-approve-placement"
            >
              <CheckCircle2 className="h-4 w-4 mr-2" />
              {approvePlacementMutation.isPending ? "Approving..." : "Save & Approve"}
            </Button>
          )}
          {envelope.status === "draft" && (
            <Button
              onClick={() => handleSaveClick("send")}
              disabled={saveMutation.isPending || saveAndSendMutation.isPending || approvePlacementMutation.isPending || placementNeedsReview}
              data-testid="button-send-envelope"
            >
              <SendHorizonal className="h-4 w-4 mr-2" />
              {saveAndSendMutation.isPending ? "Sending..." : "Send"}
            </Button>
          )}
        </div>
      </div>

      {isArchidocPlacement && (
        <div
          className={`border-b px-4 py-3 flex items-start gap-3 ${
            placementNeedsReview
              ? "bg-amber-50 dark:bg-amber-950/20 border-amber-300"
              : "bg-green-50 dark:bg-green-950/20 border-green-300"
          }`}
          data-testid="banner-placement-review"
        >
          {placementNeedsReview ? (
            <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5 flex-shrink-0" />
          ) : (
            <CheckCircle2 className="h-5 w-5 text-green-600 mt-0.5 flex-shrink-0" />
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {placementNeedsReview
                ? "Check every signer’s field, then select Save & Approve."
                : envelope.placementReviewState === "approved"
                  ? "This placement has been reviewed and approved."
                  : "Signer-specific anchors resolved with high confidence."}
            </p>
            {placementReasons.length > 0 && (
              <p className="text-xs text-muted-foreground mt-1">
                {placementReasons.map((reason) => reason.message).join(" ")}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
