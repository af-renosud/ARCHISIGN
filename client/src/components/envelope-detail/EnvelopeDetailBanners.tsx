import { Card, CardContent } from "@/components/ui/card";
import { AlertTriangle, CheckCircle2, PenTool, RefreshCw, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { UseMutationResult } from "@tanstack/react-query";
import type { EnvelopeDetail, PlacementReason } from "./envelopeDetailShared";

interface EnvelopeDetailBannersProps {
  isArchidocPlacement: boolean;
  placementNeedsReview: boolean;
  envelope: EnvelopeDetail;
  navigate: (to: string) => void;
  id: string;
  requestPlacementReviewMutation: UseMutationResult<Response, Error, void, unknown>;
  placementReasons: PlacementReason[];
  lineage: { parent: { id: number; subject: string; status: string; } | null; continuations: { id: number; subject: string; status: string; }[]; chain?: { id: number; subject: string; status: string; depth: number; isCurrent: boolean; }[]; } | undefined;
}

/**
 * ArchiDoc signature-placement card and the continuation-chain (lineage) card.
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function EnvelopeDetailBanners({
  isArchidocPlacement,
  placementNeedsReview,
  envelope,
  navigate,
  id,
  requestPlacementReviewMutation,
  placementReasons,
  lineage,
}: EnvelopeDetailBannersProps) {
  return (
    <>
      {isArchidocPlacement && (
        <Card
          className={placementNeedsReview
            ? "border-amber-400 bg-amber-50/70 dark:bg-amber-950/20"
            : "border-green-400 bg-green-50/70 dark:bg-green-950/20"}
          data-testid="card-placement-review"
        >
          <CardContent className="p-5 space-y-3">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="flex items-start gap-3">
                {placementNeedsReview ? (
                  <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 text-green-600 mt-0.5" />
                )}
                <div className="space-y-1">
                  <h2 className="font-medium" data-testid="text-placement-review-title">
                    {placementNeedsReview
                      ? "Signature placement review required"
                      : envelope.placementReviewState === "approved"
                        ? "Signature placement approved"
                        : "Automatic signature placement ready"}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {placementNeedsReview
                      ? "Automatic sending is paused until an administrator checks every signer’s field and approves the layout."
                      : envelope.placementReviewState === "approved"
                        ? `A reviewer approved revision ${envelope.placementApprovedRevision ?? envelope.placementRevision}${envelope.placementApprovedBy ? ` as ${envelope.placementApprovedBy}` : ""}.`
                        : "Every signer-specific anchor resolved exactly once and the envelope can continue automatically."}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  variant={placementNeedsReview ? "default" : "outline"}
                  onClick={() => navigate(`/envelopes/${id}/fields`)}
                  data-testid="button-open-placement-review"
                >
                  <PenTool className="h-4 w-4 mr-2" />
                  {placementNeedsReview ? "Review Fields" : "Inspect Fields"}
                </Button>
                {!placementNeedsReview && envelope.status === "draft" && (
                  <Button
                    variant="ghost"
                    onClick={() => requestPlacementReviewMutation.mutate()}
                    disabled={requestPlacementReviewMutation.isPending}
                    data-testid="button-request-placement-review"
                  >
                    <RefreshCw className={`h-4 w-4 mr-2 ${requestPlacementReviewMutation.isPending ? "animate-spin" : ""}`} />
                    Review Again
                  </Button>
                )}
              </div>
            </div>
            {placementReasons.length > 0 && (
              <ul className="text-sm space-y-1 pl-8 list-disc" data-testid="list-placement-reasons">
                {placementReasons.map((reason, index) => (
                  <li key={`${reason.code}-${index}`}>{reason.message}</li>
                ))}
              </ul>
            )}
            {placementNeedsReview && (
              <p className="text-xs font-medium text-amber-800 dark:text-amber-300" data-testid="text-placement-send-blocked">
                Invitations cannot be sent from either Archie Sign or the Archie Doc API until this review is approved.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {(lineage?.chain?.length ?? 0) > 1 && (
        <Card data-testid="card-lineage">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Link2 className="h-4 w-4 text-muted-foreground" />
              Signing History
            </div>
            <div className="space-y-1">
              {lineage!.chain!.map((entry, i) => (
                <div
                  key={entry.id}
                  className="flex items-center gap-2 text-sm flex-wrap"
                  style={{ paddingLeft: `${entry.depth * 16}px` }}
                  data-testid={`row-lineage-chain-${entry.id}`}
                >
                  <span className="text-muted-foreground text-xs w-4 text-right">{i === 0 ? "" : "↳"}</span>
                  {entry.isCurrent ? (
                    <span className="font-medium" data-testid="text-lineage-current">
                      {entry.subject}
                    </span>
                  ) : (
                    <Button
                      variant="ghost"
                      className="h-auto p-0 text-sm text-primary underline-offset-4 hover:underline"
                      onClick={() => navigate(`/envelopes/${entry.id}`)}
                      data-testid={`link-lineage-chain-${entry.id}`}
                    >
                      {entry.subject}
                    </Button>
                  )}
                  <Badge variant={entry.isCurrent ? "default" : "secondary"} className="text-xs">
                    {entry.status}
                  </Badge>
                  {entry.isCurrent && (
                    <span className="text-xs text-muted-foreground">(this envelope)</span>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}
