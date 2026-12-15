import { CancelEnvelope } from "./CancelEnvelope";
import type React from "react";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { PenTool, Send, SendHorizonal, RefreshCw, Trash2 } from "lucide-react";
import type { Signer } from "@shared/schema";
import type { UseMutationResult } from "@tanstack/react-query";
import type { EnvelopeDetail, StatusConfigEntry } from "./envelopeDetailShared";

interface EnvelopeDetailHeaderProps {
  envelope: EnvelopeDetail;
  config: StatusConfigEntry;
  StatusIcon: React.ElementType;
  navigate: (to: string) => void;
  id: string;
  placementNeedsReview: boolean;
  setSendMessage: React.Dispatch<React.SetStateAction<string>>;
  setSendDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sendMutation: UseMutationResult<Response, Error, string, unknown>;
  setContinueDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setResendRecipientIds: React.Dispatch<React.SetStateAction<number[]>>;
  pendingSigners: Signer[];
  setResendDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  resendMutation: UseMutationResult<{ resendResult?: { attempted: number; successful: number; failed: number; skipped?: number; }; }, Error, { message: string; signerIds: number[]; }, unknown>;
  setDeleteDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * Title row: subject, status, reference, dates and the action buttons (edit fields, send, continue, resend, delete).
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function EnvelopeDetailHeader({
  envelope,
  config,
  StatusIcon,
  navigate,
  id,
  placementNeedsReview,
  setSendMessage,
  setSendDialogOpen,
  sendMutation,
  setContinueDialogOpen,
  setResendRecipientIds,
  pendingSigners,
  setResendDialogOpen,
  resendMutation,
  setDeleteDialogOpen,
}: EnvelopeDetailHeaderProps) {
  return (
    <div className="flex items-center gap-3 flex-wrap">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="text-2xl font-semibold truncate" data-testid="text-envelope-subject">{envelope.subject}</h1>
          <Badge variant={config.variant} data-testid="badge-envelope-detail-status">
            <StatusIcon className="h-3 w-3 mr-1" />
            {config.label}
          </Badge>
        </div>
        <div className="flex items-center gap-4 mt-1 text-sm text-muted-foreground flex-wrap">
          {envelope.externalRef && <span>Ref: {envelope.externalRef}</span>}
          <span>Created {format(new Date(envelope.createdAt), "MMM d, yyyy 'at' h:mm a")}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {envelope.status === "draft" && (
          <>
            <Button variant="outline" onClick={() => navigate(`/envelopes/${id}/fields`)} data-testid="button-place-fields">
              <PenTool className="h-4 w-4 mr-2" />
              {placementNeedsReview ? "Review Placement" : "Place Fields"}
            </Button>
            <Button
              onClick={() => {
                setSendMessage(envelope.message ?? "");
                setSendDialogOpen(true);
              }}
              disabled={sendMutation.isPending || placementNeedsReview}
              data-testid="button-send-envelope"
            >
              <Send className="h-4 w-4 mr-2" />
              {sendMutation.isPending ? "Sending..." : "Send for Signing"}
            </Button>
          </>
        )}
        {envelope.status === "signed" && !envelope.origin && (
          <Button variant="outline" onClick={() => setContinueDialogOpen(true)} data-testid="button-continue-envelope">
            <SendHorizonal className="h-4 w-4 mr-2" />
            Send for Further Signature
          </Button>
        )}
        {["sent", "viewed", "queried"].includes(envelope.status) && (
          <Button
            variant="outline"
            onClick={() => {
              setResendRecipientIds(pendingSigners.map((signer) => signer.id));
              setResendDialogOpen(true);
            }}
            disabled={resendMutation.isPending || pendingSigners.length === 0}
            data-testid="button-resend-envelope"
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${resendMutation.isPending ? "animate-spin" : ""}`} />
            {resendMutation.isPending ? "Resending..." : "Resend Invitations"}
          </Button>
        )}
        <CancelEnvelope key={envelope.id} envelope={envelope} />
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setDeleteDialogOpen(true)}
          data-testid="button-delete-envelope"
        >
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      </div>
    </div>
  );
}
