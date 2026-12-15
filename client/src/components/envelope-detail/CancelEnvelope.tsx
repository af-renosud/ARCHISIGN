import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Ban } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { apiErrorMessage, type EnvelopeDetail } from "./envelopeDetailShared";

export function CancelEnvelope({ envelope }: { envelope: EnvelopeDetail }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { toast } = useToast();
  const cancel = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `/api/envelopes/${envelope.id}/cancel`, {
        reason: reason.trim(), confirmed: true,
      });
      return response.json() as Promise<{ notification: string }>;
    },
    onSuccess: ({ notification }) => {
      setOpen(false);
      toast({
        title: "Envelope cancelled",
        description: notification === "failed" ? "Access revoked, but partner notification failed. Check the partner record."
          : notification === "delivered" ? "Access revoked and partner notified." : "All signing links have been revoked.",
        variant: notification === "failed" ? "destructive" : "default",
      });
    },
    onError: (error: Error) => toast({ title: "Check envelope status", description: apiErrorMessage(error), variant: "destructive" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/envelopes"] }),
  });
  if (envelope.deletedAt || !["sent", "viewed", "queried"].includes(envelope.status) ||
      !envelope.signers.some(s => !s.signedAt)) return null;
  return <Dialog open={open} onOpenChange={value => {
    if (cancel.isPending) return;
    setOpen(value);
    if (!value) setReason("");
  }}>
    <Button variant="outline" className="text-destructive" onClick={() => setOpen(true)} data-testid="button-cancel-envelope">
      <Ban className="mr-2 h-4 w-4" />Cancel envelope
    </Button>
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Cancel this envelope?</DialogTitle>
        <DialogDescription className="break-words">{envelope.subject} · #{envelope.id}</DialogDescription>
      </DialogHeader>
      <div className="space-y-3 text-sm">
        <p>All signing links and verification codes will stop working. No one can sign or receive reminders. This cannot be undone.</p>
        <p>The document, existing signatures and audit trail will be kept. ArchiSign won’t email signers about this cancellation.</p>
        {envelope.webhookUrl && <p className="rounded-md bg-muted p-3 font-medium">The connected partner will receive a decline notification including your reason. This can close the partner’s workflow.</p>}
        <Label htmlFor="cancellation-reason" className="block">Reason for cancellation (required)</Label>
        <Textarea id="cancellation-reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={500}
          placeholder="This reason will appear in the audit trail." disabled={cancel.isPending} />
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" disabled={cancel.isPending} onClick={() => { setOpen(false); setReason(""); }}>Keep active</Button>
        <Button variant="destructive" disabled={!reason.trim() || cancel.isPending} onClick={() => cancel.mutate()}>
          {cancel.isPending ? "Cancelling…" : "Confirm cancellation"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
