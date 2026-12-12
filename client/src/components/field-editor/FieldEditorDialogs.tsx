import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CheckCircle2, AlertTriangle, SendHorizonal } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { EditorEnvelope, SavePrompt } from "./fieldEditorConfig";
import type { UseMutationResult } from "@tanstack/react-query";

interface FieldEditorDialogsProps {
  confirmPageOpen: number | null;
  setConfirmPageOpen: React.Dispatch<React.SetStateAction<number | null>>;
  confirmCurrentPageComplete: () => void;
  savePromptOpen: SavePrompt | null;
  setSavePromptOpen: React.Dispatch<React.SetStateAction<SavePrompt | null>>;
  setSendMessage: React.Dispatch<React.SetStateAction<string>>;
  envelope: EditorEnvelope;
  setSendDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  saveMutation: UseMutationResult<void, Error, void, unknown>;
  sendDialogOpen: boolean;
  saveAndSendMutation: UseMutationResult<void, Error, string, unknown>;
  sendMessage: string;
}

/**
 * Confirm-page, missing-fields warning and send-for-signing dialogs.
 * Moved word for word from pages/envelope-field-editor.tsx; all state stays
 * in the page and arrives through props with the same names.
 */
export function FieldEditorDialogs({
  confirmPageOpen,
  setConfirmPageOpen,
  confirmCurrentPageComplete,
  savePromptOpen,
  setSavePromptOpen,
  setSendMessage,
  envelope,
  setSendDialogOpen,
  saveMutation,
  sendDialogOpen,
  saveAndSendMutation,
  sendMessage,
}: FieldEditorDialogsProps) {
  return (
    <>
      <Dialog open={confirmPageOpen !== null} onOpenChange={(open) => !open && setConfirmPageOpen(null)}>
        <DialogContent data-testid="dialog-confirm-page-complete">
          <DialogHeader>
            <DialogTitle>
              Page {confirmPageOpen} complete?
            </DialogTitle>
            <DialogDescription>
              Once you continue, page {(confirmPageOpen ?? 0) + 1} unlocks for editing. You can
              still come back to page {confirmPageOpen} from the page rail at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmPageOpen(null)}
              data-testid="button-cancel-page-complete"
            >
              Stay on this page
            </Button>
            <Button onClick={confirmCurrentPageComplete} data-testid="button-confirm-page-complete-go">
              <CheckCircle2 className="h-4 w-4 mr-2" />
              Yes, continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Save warning dialog (missing signatures and/or missing initials) */}
      <Dialog open={savePromptOpen !== null} onOpenChange={(open) => !open && setSavePromptOpen(null)}>
        <DialogContent data-testid="dialog-save-warning">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Some fields are missing
            </DialogTitle>
            <DialogDescription>
              You can still save, but the following gaps may make it harder for signers to
              complete the document:
            </DialogDescription>
          </DialogHeader>
          {savePromptOpen?.missingSignature.length ? (
            <div className="text-sm space-y-1" data-testid="save-warning-section-signature">
              <p className="font-medium">
                Signers with no signature field
                <span className="text-xs text-muted-foreground ml-1">(admin-placed mode)</span>
              </p>
              <ul className="list-disc list-inside text-sm space-y-1">
                {savePromptOpen.missingSignature.map((name) => (
                  <li key={name} data-testid={`save-warning-missing-${name}`}>{name}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {savePromptOpen?.pagesMissingInitial.length ? (
            <div className="text-sm space-y-1" data-testid="save-warning-section-initial">
              <p className="font-medium">Pages with no initial</p>
              <ul className="list-disc list-inside text-sm space-y-1">
                {savePromptOpen.pagesMissingInitial.map(({ signer, pages }) => (
                  <li key={signer} data-testid={`save-warning-noinitial-${signer}`}>
                    {signer}: page{pages.length > 1 ? "s" : ""} {pages.join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Add the missing fields and try again, or save anyway.
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setSavePromptOpen(null)}
              data-testid="button-cancel-save"
            >
              Cancel — keep editing
            </Button>
            <Button
              onClick={() => {
                const intent = savePromptOpen?.intent ?? "save";
                setSavePromptOpen(null);
                if (intent === "send") {
                  setSendMessage(envelope?.message ?? "");
                  setSendDialogOpen(true);
                } else {
                  saveMutation.mutate();
                }
              }}
              data-testid="button-save-anyway"
            >
              {savePromptOpen?.intent === "send" ? "Send anyway" : "Save anyway"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={sendDialogOpen}
        onOpenChange={(open) => {
          if (saveAndSendMutation.isPending) return;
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
              Your field placements will be saved, then signing invitations will be emailed to all signers. Add an optional contextual message for the invitation email.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="field-editor-send-message">Optional message</Label>
            <Textarea
              id="field-editor-send-message"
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
              disabled={saveAndSendMutation.isPending}
              data-testid="button-cancel-send"
            >
              Cancel
            </Button>
            <Button
              onClick={() => saveAndSendMutation.mutate(sendMessage)}
              disabled={saveAndSendMutation.isPending}
              data-testid="button-confirm-send"
            >
              <SendHorizonal className="h-4 w-4 mr-2" />
              {saveAndSendMutation.isPending ? "Sending..." : "Save & Send Invitations"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
