import type React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Send, Trash2, RefreshCw, X, Plus, SendHorizonal } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { Signer } from "@shared/schema";
import type { UseMutationResult } from "@tanstack/react-query";

interface EnvelopeDetailDialogsProps {
  sendDialogOpen: boolean;
  sendMutation: UseMutationResult<Response, Error, string, unknown>;
  setSendDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSendMessage: React.Dispatch<React.SetStateAction<string>>;
  sendMessage: string;
  deleteDialogOpen: boolean;
  setDeleteDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setDeleteReason: React.Dispatch<React.SetStateAction<string>>;
  deleteReason: string;
  deleteMutation: UseMutationResult<Response, Error, string, unknown>;
  resendDialogOpen: boolean;
  resendMutation: UseMutationResult<{ resendResult?: { attempted: number; successful: number; failed: number; skipped?: number; }; }, Error, { message: string; signerIds: number[]; }, unknown>;
  setResendDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setResendMessage: React.Dispatch<React.SetStateAction<string>>;
  setResendRecipientIds: React.Dispatch<React.SetStateAction<number[]>>;
  pendingSigners: Signer[];
  resendRecipientIds: number[];
  resendMessage: string;
  continueDialogOpen: boolean;
  setContinueDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setContinueSigners: React.Dispatch<React.SetStateAction<{ email: string; fullName: string; }[]>>;
  continueSigners: { email: string; fullName: string; }[];
  continueMutation: UseMutationResult<{ id: number; }, Error, { email: string; fullName: string; }[], unknown>;
}

/**
 * Send, delete, resend-invitations and continuation dialogs.
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function EnvelopeDetailDialogs({
  sendDialogOpen,
  sendMutation,
  setSendDialogOpen,
  setSendMessage,
  sendMessage,
  deleteDialogOpen,
  setDeleteDialogOpen,
  setDeleteReason,
  deleteReason,
  deleteMutation,
  resendDialogOpen,
  resendMutation,
  setResendDialogOpen,
  setResendMessage,
  setResendRecipientIds,
  pendingSigners,
  resendRecipientIds,
  resendMessage,
  continueDialogOpen,
  setContinueDialogOpen,
  setContinueSigners,
  continueSigners,
  continueMutation,
}: EnvelopeDetailDialogsProps) {
  return (
    <>
      <Dialog
        open={sendDialogOpen}
        onOpenChange={(open) => {
          if (sendMutation.isPending) return;
          setSendDialogOpen(open);
          if (!open) setSendMessage("");
        }}
      >
        <DialogContent
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          data-testid="dialog-send-envelope"
        >
          <DialogHeader>
            <DialogTitle>Send for Signing</DialogTitle>
            <DialogDescription>
              Signing invitations will be emailed to all signers. Add an optional contextual message that will appear in the invitation email.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="send-message">Optional message</Label>
            <Textarea
              id="send-message"
              placeholder="e.g. Please review and sign these plans by Friday."
              value={sendMessage}
              onChange={(e) => setSendMessage(e.target.value)}
              maxLength={5000}
              className="min-h-[120px]"
              data-testid="input-send-message"
            />
            <p className="text-xs text-muted-foreground text-right">
              {sendMessage.length.toLocaleString()} / 5,000
            </p>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setSendDialogOpen(false);
                setSendMessage("");
              }}
              disabled={sendMutation.isPending}
              data-testid="button-cancel-send"
            >
              Cancel
            </Button>
            <Button
              onClick={() => sendMutation.mutate(sendMessage)}
              disabled={sendMutation.isPending}
              data-testid="button-confirm-send"
            >
              <Send className="h-4 w-4 mr-2" />
              {sendMutation.isPending ? "Sending..." : "Send Invitations"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteDialogOpen} onOpenChange={(open) => { setDeleteDialogOpen(open); if (!open) setDeleteReason(""); }}>
        <DialogContent
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Delete Envelope</DialogTitle>
            <DialogDescription>
              This moves the envelope to deleted items. Deletion does not revoke active signing links. To stop signing, cancel the envelope first. Please provide a reason for this deletion — it will be recorded in the audit trail.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="delete-reason">Reason for deletion</Label>
            <Textarea
              id="delete-reason"
              placeholder="e.g. Duplicate envelope, client cancelled project, incorrect document..."
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              className="min-h-[100px]"
              data-testid="input-delete-reason"
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setDeleteDialogOpen(false); setDeleteReason(""); }} data-testid="button-cancel-delete">
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteMutation.mutate(deleteReason)}
              disabled={deleteReason.trim().length === 0 || deleteMutation.isPending}
              data-testid="button-confirm-delete"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              {deleteMutation.isPending ? "Deleting..." : "Delete Envelope"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={resendDialogOpen}
        onOpenChange={(open) => {
          if (resendMutation.isPending) return;
          setResendDialogOpen(open);
          if (!open) {
            setResendMessage("");
            setResendRecipientIds([]);
          }
        }}
      >
        <DialogContent
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          data-testid="dialog-resend-invitations"
        >
          <DialogHeader>
            <DialogTitle>Resend Invitations</DialogTitle>
            <DialogDescription>
              Choose which pending signers should receive another invitation. All pending signers are selected initially.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <Label>Recipients</Label>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => setResendRecipientIds(pendingSigners.map((signer) => signer.id))}
                    disabled={resendMutation.isPending}
                    data-testid="button-select-all-resend-recipients"
                  >
                    Select all
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => setResendRecipientIds([])}
                    disabled={resendMutation.isPending}
                    data-testid="button-clear-resend-recipients"
                  >
                    Clear
                  </Button>
                </div>
              </div>
              <div className="max-h-52 overflow-y-auto rounded-md border divide-y">
                {pendingSigners.map((signer) => (
                  <label
                    key={signer.id}
                    className="flex items-start gap-3 p-3 cursor-pointer hover:bg-muted/50"
                    data-testid={`row-resend-recipient-${signer.id}`}
                  >
                    <Checkbox
                      checked={resendRecipientIds.includes(signer.id)}
                      onCheckedChange={(checked) => {
                        setResendRecipientIds((current) => checked
                          ? Array.from(new Set([...current, signer.id]))
                          : current.filter((signerId) => signerId !== signer.id));
                      }}
                      disabled={resendMutation.isPending}
                      aria-label={`Resend invitation to ${signer.fullName}`}
                      data-testid={`checkbox-resend-recipient-${signer.id}`}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium truncate">{signer.fullName}</span>
                      <span className="block text-xs text-muted-foreground truncate">{signer.email}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className={`text-xs ${resendRecipientIds.length === 0 ? "text-destructive" : "text-muted-foreground"}`} data-testid="text-resend-selection-count">
                {resendRecipientIds.length === 0
                  ? "Select at least one signer."
                  : `${resendRecipientIds.length} of ${pendingSigners.length} pending ${pendingSigners.length === 1 ? "signer" : "signers"} selected.`}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="resend-message">Optional message</Label>
              <Textarea
                id="resend-message"
                placeholder="e.g. Just a friendly reminder — please sign by Friday."
                value={resendMessage}
                onChange={(e) => setResendMessage(e.target.value)}
                maxLength={5000}
                className="min-h-[100px]"
                data-testid="input-resend-message"
              />
              <p className="text-xs text-muted-foreground text-right">
                {resendMessage.length.toLocaleString()} / 5,000
              </p>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setResendDialogOpen(false);
                setResendMessage("");
                setResendRecipientIds([]);
              }}
              disabled={resendMutation.isPending}
              data-testid="button-cancel-resend"
            >
              Cancel
            </Button>
            <Button
              onClick={() => resendMutation.mutate({
                message: resendMessage,
                signerIds: resendRecipientIds,
              })}
              disabled={resendMutation.isPending || resendRecipientIds.length === 0}
              data-testid="button-confirm-resend"
            >
              <RefreshCw className={`h-4 w-4 mr-2 ${resendMutation.isPending ? "animate-spin" : ""}`} />
              {resendMutation.isPending
                ? "Resending..."
                : `Resend to ${resendRecipientIds.length} ${resendRecipientIds.length === 1 ? "signer" : "signers"}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={continueDialogOpen} onOpenChange={(open) => { setContinueDialogOpen(open); if (!open) setContinueSigners([{ email: "", fullName: "" }]); }}>
        <DialogContent
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Send for Further Signature</DialogTitle>
            <DialogDescription>
              This creates a new, separate envelope from the signed document so additional people can sign it — no re-upload needed. This completed envelope stays unchanged, and the two envelopes will be linked.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {continueSigners.map((s, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  placeholder="Full name"
                  value={s.fullName}
                  onChange={(e) => setContinueSigners((prev) => prev.map((p, j) => j === i ? { ...p, fullName: e.target.value } : p))}
                  data-testid={`input-continue-name-${i}`}
                />
                <Input
                  type="email"
                  placeholder="Email address"
                  value={s.email}
                  onChange={(e) => setContinueSigners((prev) => prev.map((p, j) => j === i ? { ...p, email: e.target.value } : p))}
                  data-testid={`input-continue-email-${i}`}
                />
                {continueSigners.length > 1 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setContinueSigners((prev) => prev.filter((_, j) => j !== i))}
                    data-testid={`button-continue-remove-signer-${i}`}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setContinueSigners((prev) => [...prev, { email: "", fullName: "" }])}
              data-testid="button-continue-add-signer"
            >
              <Plus className="h-4 w-4 mr-2" />
              Add another signer
            </Button>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setContinueDialogOpen(false); setContinueSigners([{ email: "", fullName: "" }]); }} data-testid="button-cancel-continue">
              Cancel
            </Button>
            <Button
              onClick={() => continueMutation.mutate(continueSigners.map((s) => ({ email: s.email.trim(), fullName: s.fullName.trim() })))}
              disabled={
                continueMutation.isPending ||
                continueSigners.some((s) => !s.fullName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email.trim()))
              }
              data-testid="button-confirm-continue"
            >
              <SendHorizonal className="h-4 w-4 mr-2" />
              {continueMutation.isPending ? "Creating..." : "Create Continuation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
