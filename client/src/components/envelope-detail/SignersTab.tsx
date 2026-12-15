import type React from "react";
import { TabsContent } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ContactCombobox, isSharedInbox, SharedInboxNotice, type ContactPick } from "@/components/ContactCombobox";
import { Button } from "@/components/ui/button";
import { Plus, Users as UsersIcon, CheckCircle2, Eye, Clock, Copy, EyeOff, KeyRound, Trash2, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import type { Signer } from "@shared/schema";
import type { UseMutationResult } from "@tanstack/react-query";
import { CredentialRow, type EnvelopeDetail } from "./envelopeDetailShared";

interface SignersTabProps {
  isDraftEnvelope: boolean;
  addSignerOpen: boolean;
  newSigner: ContactPick | null;
  setNewSigner: React.Dispatch<React.SetStateAction<ContactPick | null>>;
  sharedEmailMap: Map<string, number>;
  envelope: EnvelopeDetail;
  addSignerMutation: UseMutationResult<Signer, Error, ContactPick, unknown>;
  setAddSignerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  copySigningLink: (token: string) => void;
  toggleReveal: (signerId: number) => void;
  revealedCreds: Record<number, boolean>;
  setSignerToRemove: React.Dispatch<React.SetStateAction<Signer | null>>;
  copyValue: (value: string, label: string) => void;
  signerToRemove: Signer | null;
  removeSignerMutation: UseMutationResult<Signer, Error, Signer, unknown>;
}

/**
 * Signers tab (add signer, signer cards with credentials) and the remove-signer confirmation.
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function SignersTab({
  isDraftEnvelope,
  addSignerOpen,
  newSigner,
  setNewSigner,
  sharedEmailMap,
  envelope,
  addSignerMutation,
  setAddSignerOpen,
  copySigningLink,
  toggleReveal,
  revealedCreds,
  setSignerToRemove,
  copyValue,
  signerToRemove,
  removeSignerMutation,
}: SignersTabProps) {
  return (
    <>
      <TabsContent value="signers" className="mt-4 space-y-3">
        {isDraftEnvelope && (
          <Card data-testid="card-add-signer">
            <CardContent className="p-5">
              {addSignerOpen ? (
                <div className="space-y-3">
                  <Label className="text-xs">New signer</Label>
                  <ContactCombobox
                    value={newSigner}
                    onChange={setNewSigner}
                    placeholder="Search contacts or add new…"
                    testIdPrefix="add-signer"
                  />
                  {newSigner && isSharedInbox(sharedEmailMap, newSigner.email) && (
                    <SharedInboxNotice email={newSigner.email} testId="add-signer-shared-notice" />
                  )}
                  {newSigner && envelope.signers?.some((s) => s.email.toLowerCase() === newSigner.email.toLowerCase()) && (
                    <p className="text-xs text-destructive" data-testid="text-add-signer-duplicate">
                      This email is already a signer on this envelope.
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={() => newSigner && addSignerMutation.mutate(newSigner)}
                      disabled={
                        !newSigner?.email ||
                        !newSigner?.fullName ||
                        addSignerMutation.isPending ||
                        !!envelope.signers?.some((s) => s.email.toLowerCase() === newSigner.email.toLowerCase())
                      }
                      data-testid="button-confirm-add-signer"
                    >
                      {addSignerMutation.isPending ? "Adding…" : "Add signer"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => { setAddSignerOpen(false); setNewSigner(null); }}
                      data-testid="button-cancel-add-signer"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-sm text-muted-foreground">
                    Signers can be added or removed until the envelope is sent.
                  </p>
                  <Button size="sm" variant="outline" onClick={() => setAddSignerOpen(true)} data-testid="button-open-add-signer">
                    <Plus className="h-3 w-3 mr-1.5" />
                    Add signer
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
        {envelope.signers?.map((signer) => (
          <Card key={signer.id}>
            <CardContent className="p-5">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium" data-testid={`text-signer-name-${signer.id}`}>{signer.fullName}</p>
                    {isSharedInbox(sharedEmailMap, signer.email) && (
                      <Badge
                        variant="outline"
                        className="text-[10px] px-1.5 py-0 border-amber-500/60 text-amber-700 dark:text-amber-400"
                        data-testid={`badge-shared-inbox-${signer.id}`}
                        title="Multiple active contacts share this inbox — verify the signer name is correct"
                      >
                        <UsersIcon className="h-2.5 w-2.5 mr-0.5" />
                        shared inbox
                      </Badge>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{signer.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  {signer.signedAt ? (
                    <Badge variant="default">
                      <CheckCircle2 className="h-3 w-3 mr-1" />
                      Signed {format(new Date(signer.signedAt), "MMM d")}
                    </Badge>
                  ) : envelope.status === "void" ? (
                    <Badge variant="secondary">Cancelled</Badge>
                  ) : signer.otpVerified ? (
                    <Badge variant="outline">
                      <Eye className="h-3 w-3 mr-1" />
                      Verified
                    </Badge>
                  ) : signer.lastViewedAt ? (
                    <Badge variant="secondary">
                      <Eye className="h-3 w-3 mr-1" />
                      Viewed
                    </Badge>
                  ) : (
                    <Badge variant="secondary">
                      <Clock className="h-3 w-3 mr-1" />
                      Pending
                    </Badge>
                  )}
                  {envelope.status !== "void" && <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copySigningLink(signer.accessToken)}
                    data-testid={`button-copy-link-${signer.id}`}
                  >
                    <Copy className="h-3 w-3 mr-1.5" />
                    Copy Link
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => toggleReveal(signer.id)}
                    data-testid={`button-toggle-creds-${signer.id}`}
                  >
                    {revealedCreds[signer.id] ? (
                      <><EyeOff className="h-3 w-3 mr-1.5" />Hide credentials</>
                    ) : (
                      <><KeyRound className="h-3 w-3 mr-1.5" />Reveal credentials</>
                    )}
                  </Button>
                  </>}
                  {isDraftEnvelope && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => setSignerToRemove(signer)}
                      disabled={(envelope.signers?.length ?? 0) <= 1}
                      title={(envelope.signers?.length ?? 0) <= 1 ? "An envelope must keep at least one signer" : "Remove signer"}
                      data-testid={`button-remove-signer-${signer.id}`}
                    >
                      <Trash2 className="h-3 w-3 mr-1.5" />
                      Remove
                    </Button>
                  )}
                </div>
              </div>

              {envelope.status !== "void" && revealedCreds[signer.id] && (
                <div className="mt-4 pt-4 border-t space-y-3">
                  <div className="flex items-start gap-2 p-3 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                    <Shield className="h-4 w-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                    <p className="text-xs text-amber-900 dark:text-amber-200">
                      The access token is a bearer credential. Anyone with this token can sign as this signer until the envelope is completed. Share only over a secure channel.
                    </p>
                  </div>

                  <CredentialRow
                    label="Access URL"
                    value={`${window.location.origin}/sign/${signer.accessToken}`}
                    signerId={signer.id}
                    field="accessUrl"
                    onCopy={copyValue}
                    mono
                  />
                  <CredentialRow
                    label="Access Token"
                    value={signer.accessToken}
                    signerId={signer.id}
                    field="accessToken"
                    onCopy={copyValue}
                    mono
                    sensitive
                  />
                  <CredentialRow
                    label="OTP Destination"
                    value={signer.email}
                    signerId={signer.id}
                    field="otpDestination"
                    onCopy={copyValue}
                  />
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </TabsContent>

      <AlertDialog open={!!signerToRemove} onOpenChange={(open) => { if (!open && !removeSignerMutation.isPending) setSignerToRemove(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {signerToRemove?.fullName}?</AlertDialogTitle>
            <AlertDialogDescription>
              {signerToRemove?.email} will be removed from this envelope. Any fields placed for this signer will also be deleted. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeSignerMutation.isPending} data-testid="button-cancel-remove-signer">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (signerToRemove) removeSignerMutation.mutate(signerToRemove);
              }}
              disabled={removeSignerMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-remove-signer"
            >
              {removeSignerMutation.isPending ? "Removing…" : "Remove signer"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
