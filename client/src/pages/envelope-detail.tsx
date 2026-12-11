import { useQuery, useMutation } from "@tanstack/react-query";
import { useParams, useLocation, useSearch } from "wouter";
import { dashboardReturnUrl } from "@/lib/dashboard-navigation";
import { DocumentReview } from "@/components/document-review";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  ArrowLeft, Send, Copy, ExternalLink, FileText, Eye, Clock,
  AlertTriangle, CheckCircle2, MessageSquare, Shield, Users, Trash2, RefreshCw, PenTool,
  KeyRound, EyeOff, Award, Fingerprint, Download, SendHorizonal, Link2, Plus, X
} from "lucide-react";
import { Input } from "@/components/ui/input";
import type { Envelope, Signer, CommunicationLog, AuditEvent, Contact } from "@shared/schema";
import { ContactCombobox, type ContactPick, SharedInboxNotice, buildSharedEmailMap, isSharedInbox } from "@/components/ContactCombobox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Users as UsersIcon } from "lucide-react";
import { format } from "date-fns";
import { useState, useMemo } from "react";

const statusConfig: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline"; icon: any; color: string }> = {
  draft: { label: "Draft", variant: "secondary", icon: FileText, color: "text-muted-foreground" },
  sent: { label: "Sent", variant: "default", icon: Send, color: "text-primary" },
  viewed: { label: "Viewed", variant: "outline", icon: Eye, color: "text-blue-600 dark:text-blue-400" },
  queried: { label: "Queried", variant: "destructive", icon: AlertTriangle, color: "text-destructive" },
  signed: { label: "Signed", variant: "default", icon: CheckCircle2, color: "text-green-600 dark:text-green-400" },
  declined: { label: "Declined", variant: "destructive", icon: AlertTriangle, color: "text-destructive" },
};

type EnvelopeDetail = Envelope & {
  signers: Signer[];
  communicationLogs: CommunicationLog[];
  auditEvents: AuditEvent[];
};

type PlacementReason = { code: string; message: string };

/** apiRequest errors look like "409: {json}"; surface the server's message. */
function apiErrorMessage(err: Error): string {
  const match = err.message.match(/^\d{3}: ([\s\S]*)$/);
  if (!match) return err.message;
  try {
    const body = JSON.parse(match[1]);
    return typeof body?.message === "string" ? body.message : err.message;
  } catch {
    return match[1];
  }
}

function parsePlacementReasons(value: string | null | undefined): PlacementReason[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((reason) => reason && typeof reason.message === "string")
      : [];
  } catch {
    return [];
  }
}

interface CredentialRowProps {
  label: string;
  value: string;
  signerId: number;
  field: string;
  onCopy: (value: string, label: string) => void;
  mono?: boolean;
  sensitive?: boolean;
}

function CredentialRow({ label, value, signerId, field, onCopy, mono, sensitive }: CredentialRowProps) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" data-testid={`label-cred-${field}-${signerId}`}>
        {label}
      </Label>
      <div className="flex items-center gap-2">
        <code
          className={`flex-1 min-w-0 truncate text-xs px-3 py-2 rounded-md bg-muted ${mono ? "font-mono" : ""} ${sensitive ? "select-all" : ""}`}
          data-testid={`text-cred-${field}-${signerId}`}
          title={value}
        >
          {value}
        </code>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onCopy(value, label)}
          data-testid={`button-copy-${field}-${signerId}`}
        >
          <Copy className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}

export default function EnvelopeDetail() {
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const returnTo = dashboardReturnUrl(useSearch());
  const backLabel = returnTo ? "Back to filtered list" : "Back to dashboard";
  const backButton = (
    <Button variant="outline" onClick={() => navigate(returnTo || "/")} data-testid="button-back-detail">
      <ArrowLeft className="h-4 w-4 mr-2" aria-hidden="true" />
      {backLabel}
    </Button>
  );
  const { toast } = useToast();
  const [replyMessage, setReplyMessage] = useState("");
  const [activeTab, setActiveTab] = useState("overview");
  const [sendDialogOpen, setSendDialogOpen] = useState(false);
  const [sendMessage, setSendMessage] = useState("");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [resendDialogOpen, setResendDialogOpen] = useState(false);
  const [resendMessage, setResendMessage] = useState("");
  const [resendRecipientIds, setResendRecipientIds] = useState<number[]>([]);
  const [continueDialogOpen, setContinueDialogOpen] = useState(false);
  const [continueSigners, setContinueSigners] = useState<{ email: string; fullName: string }[]>([
    { email: "", fullName: "" },
  ]);
  const [revealedCreds, setRevealedCreds] = useState<Record<number, boolean>>({});
  const [addSignerOpen, setAddSignerOpen] = useState(false);
  const [newSigner, setNewSigner] = useState<ContactPick | null>(null);
  const [signerToRemove, setSignerToRemove] = useState<Signer | null>(null);

  const { data: envelope, isLoading } = useQuery<EnvelopeDetail>({
    queryKey: ["/api/envelopes", id],
    enabled: !!id,
    refetchInterval: 30000,
  });

  // v1.3.2: surface a shared-inbox warning chip next to any signer whose email
  // resolves to >1 active contact across both sources. Read-only echo of the
  // pre-send picker warning. URL-only queryKey so the default queryFn (which
  // does queryKey.join("/")) hits /api/contacts cleanly.
  const { data: contacts } = useQuery<Contact[]>({ queryKey: ["/api/contacts"] });

  // Continuation lineage: predecessor / successors of this envelope.
  const { data: lineage } = useQuery<{
    parent: { id: number; subject: string; status: string } | null;
    continuations: { id: number; subject: string; status: string }[];
    chain?: { id: number; subject: string; status: string; depth: number; isCurrent: boolean }[];
  }>({
    queryKey: ["/api/envelopes", id, "lineage"],
    enabled: !!id,
  });
  const sharedEmailMap = useMemo(() => buildSharedEmailMap(contacts), [contacts]);

  const sendMutation = useMutation({
    mutationFn: (message: string) =>
      apiRequest("POST", `/api/envelopes/${id}/send`, { message }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes", id] });
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes"] });
      setSendDialogOpen(false);
      setSendMessage("");
      toast({ title: "Envelope sent", description: "Signing invitations have been emailed to all signers." });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const refreshAfterSignerChange = () => {
    // Prefix match also refreshes the annotations and lineage queries.
    void queryClient.invalidateQueries({ queryKey: ["/api/envelopes", id] });
    void queryClient.invalidateQueries({ queryKey: ["/api/envelopes"] });
  };

  const addSignerMutation = useMutation({
    mutationFn: async (pick: ContactPick) => {
      const res = await apiRequest("POST", `/api/envelopes/${id}/signers`, {
        fullName: pick.fullName,
        email: pick.email,
      });
      return res.json() as Promise<Signer>;
    },
    onSuccess: (signer) => {
      refreshAfterSignerChange();
      setAddSignerOpen(false);
      setNewSigner(null);
      toast({ title: "Signer added", description: `${signer.fullName} was added to this envelope.` });
    },
    onError: (err: Error) => {
      toast({ title: "Could not add signer", description: apiErrorMessage(err), variant: "destructive" });
    },
  });

  const removeSignerMutation = useMutation({
    mutationFn: async (signer: Signer) => {
      await apiRequest("DELETE", `/api/envelopes/${id}/signers/${signer.id}`);
      return signer;
    },
    onSuccess: (signer) => {
      refreshAfterSignerChange();
      setSignerToRemove(null);
      toast({ title: "Signer removed", description: `${signer.fullName} and their fields were removed.` });
    },
    onError: (err: Error) => {
      setSignerToRemove(null);
      toast({ title: "Could not remove signer", description: apiErrorMessage(err), variant: "destructive" });
    },
  });

  const requestPlacementReviewMutation = useMutation({
    mutationFn: () =>
      apiRequest("POST", `/api/envelopes/${id}/placement-review/request`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes", id] });
      toast({
        title: "Placement returned to review",
        description: "The envelope cannot be sent until its field placement is approved again.",
      });
    },
    onError: (err: Error) => {
      toast({ title: "Could not request review", description: err.message, variant: "destructive" });
    },
  });

  const replyMutation = useMutation({
    mutationFn: (message: string) => apiRequest("POST", `/api/envelopes/${id}/reply`, { message }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes", id] });
      setReplyMessage("");
      toast({ title: "Reply sent", description: "Your response has been sent via email." });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const resendMutation = useMutation({
    mutationFn: async ({ message, signerIds }: { message: string; signerIds: number[] }) => {
      const response = await apiRequest("POST", `/api/envelopes/${id}/resend`, {
        ...(message.trim() ? { message: message.trim() } : {}),
        signerIds,
      });
      return response.json() as Promise<{
        resendResult?: { attempted: number; successful: number; failed: number; skipped?: number };
      }>;
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes", id] });
      setResendDialogOpen(false);
      setResendMessage("");
      setResendRecipientIds([]);
      const delivery = result.resendResult;
      if (delivery?.failed || delivery?.skipped) {
        const skippedText = delivery.skipped
          ? `; ${delivery.skipped} skipped because signing was complete or another reminder was in progress`
          : "";
        toast({
          title: "Some invitations were not resent",
          description: `${delivery.successful} sent successfully; ${delivery.failed} failed${skippedText}.`,
          variant: "destructive",
        });
      } else {
        const count = delivery?.successful ?? 0;
        toast({
          title: count === 1 ? "Invitation resent" : "Invitations resent",
          description: `Reminder ${count === 1 ? "email has" : "emails have"} been sent to ${count} selected ${count === 1 ? "signer" : "signers"}.`,
        });
      }
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const continueMutation = useMutation({
    mutationFn: async (signers: { email: string; fullName: string }[]) => {
      const res = await apiRequest("POST", `/api/envelopes/${id}/continue`, { signers });
      return (await res.json()) as { id: number };
    },
    onSuccess: (child) => {
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes", id, "lineage"] });
      setContinueDialogOpen(false);
      setContinueSigners([{ email: "", fullName: "" }]);
      toast({
        title: "Continuation created",
        description: "A new linked envelope was created from the signed document. Place the new signer's fields, then send.",
      });
      navigate(`/envelopes/${child.id}/fields`);
    },
    onError: (err: Error) => {
      let description = err.message;
      const jsonStart = err.message.indexOf("{");
      if (jsonStart !== -1) {
        try {
          const body = JSON.parse(err.message.slice(jsonStart));
          if (body.message) description = body.message;
        } catch { /* keep raw message */ }
      }
      toast({ title: "Could not create continuation", description, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (reason: string) => apiRequest("POST", `/api/envelopes/${id}/soft-delete`, { reason }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/envelopes"] });
      setDeleteDialogOpen(false);
      setDeleteReason("");
      toast({ title: "Envelope deleted", description: "The envelope has been moved to the deleted items." });
      navigate(returnTo || "/");
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        {backButton}
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (!envelope) {
    return (
      <div className="flex flex-col items-center justify-center h-full py-16">
        <FileText className="h-12 w-12 text-muted-foreground/40 mb-4" />
        <h3 className="font-medium text-muted-foreground">Envelope not found</h3>
        <Button variant="outline" onClick={() => navigate(returnTo || "/")} className="mt-4" data-testid="button-back-not-found">
          {backLabel}
        </Button>
      </div>
    );
  }

  const config = statusConfig[envelope.status] || statusConfig.draft;
  const StatusIcon = config.icon;
  const pendingSigners = envelope.signers.filter((signer) => !signer.signedAt);
  const isArchidocPlacement = envelope.origin === "archidoc" && envelope.placementReviewState !== "not_required";
  const isDraftEnvelope = envelope.status === "draft";
  const placementNeedsReview =
    envelope.placementReviewState === "review_required" ||
    (envelope.placementReviewState === "approved" &&
      envelope.placementApprovedRevision !== envelope.placementRevision);
  const placementReasons = parsePlacementReasons(envelope.placementReasons);

  const copySigningLink = (token: string) => {
    const url = `${window.location.origin}/sign/${token}`;
    navigator.clipboard.writeText(url).then(
      () => toast({ title: "Link copied", description: "Signing link copied to clipboard." }),
      () => toast({ title: "Copy failed", description: "Could not access the clipboard. Copy the link manually.", variant: "destructive" }),
    );
  };

  const copyValue = (value: string, label: string) => {
    navigator.clipboard.writeText(value).then(
      () => toast({ title: `${label} copied`, description: "Value copied to clipboard." }),
      () => toast({ title: "Copy failed", description: "Could not access the clipboard. Copy the value manually.", variant: "destructive" }),
    );
  };

  const toggleReveal = (signerId: number) => {
    setRevealedCreds((prev) => ({ ...prev, [signerId]: !prev[signerId] }));
  };

  return (
    <div className="flex flex-col h-full overflow-auto">
      <div className="p-6 space-y-6">
        {backButton}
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
          <div className="flex items-center gap-2">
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

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full min-w-0">
          <TabsList className="envelope-review-tabs" data-testid="tabs-envelope-detail">
            <TabsTrigger value="overview" data-testid="tab-overview">
              <FileText className="h-3.5 w-3.5 mr-1.5" />
              Overview
            </TabsTrigger>
            <TabsTrigger value="signers" data-testid="tab-signers">
              <Users className="h-3.5 w-3.5 mr-1.5" />
              Signers
            </TabsTrigger>
            <TabsTrigger value="communication" data-testid="tab-communication">
              <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
              Communication
              {envelope.communicationLogs?.length > 0 && (
                <Badge variant="secondary" className="ml-1.5 text-xs">{envelope.communicationLogs.length}</Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="audit" data-testid="tab-audit">
              <Shield className="h-3.5 w-3.5 mr-1.5" />
              Audit Trail
            </TabsTrigger>
            <TabsTrigger value="certificate" data-testid="tab-certificate">
              <Award className="h-3.5 w-3.5 mr-1.5" />
              Certificate
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="mt-4 space-y-4">
            <div className="grid md:grid-cols-2 gap-4">
              <Card>
                <CardContent className="p-5 space-y-3">
                  <h3 className="font-medium text-sm">Document Info</h3>
                  <Separator />
                  <div data-testid="summary-envelope-id">
                    <InfoRow label="Envelope ID" value={`#${envelope.id}`} />
                  </div>
                  <InfoRow label="Subject" value={envelope.subject} />
                  <InfoRow label="Reference" value={envelope.externalRef || "—"} />
                  <InfoRow label="Total Pages" value={String(envelope.totalPages)} />
                  <InfoRow label="Status" value={config.label} />
                  {envelope.webhookUrl && <InfoRow label="Webhook" value={envelope.webhookUrl} />}
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-5 space-y-3">
                  <h3 className="font-medium text-sm">Timeline</h3>
                  <Separator />
                  <InfoRow label="Created" value={format(new Date(envelope.createdAt), "PPp")} />
                  {(() => {
                    const evts = [...(envelope.auditEvents || [])].sort(
                      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
                    );
                    const sentEvt = evts.find((e) => /sent for signing|sent via api|invitation/i.test(e.eventType));
                    const resentEvts = evts.filter((e) => /resent/i.test(e.eventType));
                    return (
                      <>
                        {sentEvt && (
                          <div data-testid="row-timeline-sent">
                            <InfoRow label="Sent" value={format(new Date(sentEvt.timestamp), "PPp")} />
                          </div>
                        )}
                        {resentEvts.map((e, i) => (
                          <div key={e.id ?? i} data-testid={`row-timeline-resent-${i}`}>
                            <InfoRow
                              label={resentEvts.length > 1 ? `Resent (${i + 1})` : "Resent"}
                              value={format(new Date(e.timestamp), "PPp")}
                            />
                          </div>
                        ))}
                      </>
                    );
                  })()}
                  <InfoRow label="Last Updated" value={format(new Date(envelope.updatedAt), "PPp")} />
                  {envelope.signers?.some(s => s.lastViewedAt) && (
                    <InfoRow label="Last Viewed" value={format(new Date(envelope.signers.find(s => s.lastViewedAt)!.lastViewedAt!), "PPp")} />
                  )}
                  {envelope.signers?.some(s => s.signedAt) && (
                    <InfoRow label="Signed" value={format(new Date(envelope.signers.find(s => s.signedAt)!.signedAt!), "PPp")} />
                  )}
                </CardContent>
              </Card>
            </div>
            <DocumentReview
              key={envelope.id}
              envelopeId={envelope.id}
              subject={envelope.subject}
              reference={envelope.externalRef}
              totalPages={envelope.totalPages}
              originalUrl={envelope.originalPdfUrl}
              signedUrl={envelope.signedPdfUrl}
              onCertificate={() => {
                setActiveTab("certificate");
                requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="tab-certificate"]')?.focus());
              }}
            />
          </TabsContent>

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

                  {revealedCreds[signer.id] && (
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

          <TabsContent value="communication" className="mt-4 space-y-4">
            {envelope.communicationLogs?.length > 0 ? (
              <div className="space-y-3">
                {envelope.communicationLogs.map((log) => (
                  <Card key={log.id}>
                    <CardContent className="p-4">
                      <div className="flex items-start gap-3">
                        <div className={`flex h-8 w-8 items-center justify-center rounded-md flex-shrink-0 ${log.isExternalQuery ? "bg-destructive/10" : "bg-primary/10"}`}>
                          <MessageSquare className={`h-4 w-4 ${log.isExternalQuery ? "text-destructive" : "text-primary"}`} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-medium">{log.senderEmail}</span>
                            {log.isExternalQuery && <Badge variant="destructive" className="text-xs">Query</Badge>}
                            <span className="text-xs text-muted-foreground">{format(new Date(log.timestamp), "PPp")}</span>
                          </div>
                          <p className="text-sm mt-1 text-muted-foreground whitespace-pre-wrap">{log.messageBody}</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <MessageSquare className="h-10 w-10 text-muted-foreground/30 mb-3" />
                <p className="text-sm text-muted-foreground">No communication yet</p>
              </div>
            )}

            {envelope.status === "queried" && (
              <Card>
                <CardContent className="p-4 space-y-3">
                  <h4 className="text-sm font-medium">Reply to Query</h4>
                  <Textarea
                    placeholder="Type your response to the signer's query..."
                    value={replyMessage}
                    onChange={(e) => setReplyMessage(e.target.value)}
                    rows={3}
                    data-testid="input-reply-message"
                  />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      onClick={() => replyMutation.mutate(replyMessage)}
                      disabled={!replyMessage.trim() || replyMutation.isPending}
                      data-testid="button-send-reply"
                    >
                      <Send className="h-3 w-3 mr-1.5" />
                      {replyMutation.isPending ? "Sending..." : "Send Reply"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          <TabsContent value="audit" className="mt-4">
            {envelope.auditEvents?.length > 0 ? (
              <Card>
                <CardContent className="p-0">
                  <div className="divide-y">
                    {envelope.auditEvents.map((event) => (
                      <div key={event.id} className="flex items-center gap-3 p-4">
                        <div className="flex h-2 w-2 rounded-full bg-primary flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm">{event.eventType}</p>
                          {event.actorEmail && <p className="text-xs text-muted-foreground">{event.actorEmail}</p>}
                        </div>
                        <span className="text-xs text-muted-foreground flex-shrink-0">
                          {format(new Date(event.timestamp), "PPp")}
                        </span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <Shield className="h-10 w-10 text-muted-foreground/30 mb-3" />
                <p className="text-sm text-muted-foreground">No audit events yet</p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="certificate" className="mt-4">
            <CertificatePanel envelope={envelope} />
          </TabsContent>
        </Tabs>
      </div>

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
              This will move the envelope to deleted items. Please provide a reason for this deletion — it will be recorded in the audit trail.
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
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-sm text-muted-foreground flex-shrink-0">{label}</span>
      <span className="text-sm text-right break-all">{value}</span>
    </div>
  );
}

interface CertificatePanelProps {
  envelope: EnvelopeDetail;
}

function DownloadCertificateButton({ envelopeId }: { envelopeId: number }) {
  const { toast } = useToast();
  const [downloading, setDownloading] = useState(false);
  const handleDownload = async () => {
    setDownloading(true);
    try {
      const res = await fetch(`/api/envelopes/${envelopeId}/certificate.pdf`, {
        credentials: "include",
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(msg || `Download failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `certificate_envelope_${envelopeId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({
        title: "Could not download certificate",
        description: err?.message || "Unknown error",
        variant: "destructive",
      });
    } finally {
      setDownloading(false);
    }
  };
  return (
    <Button
      variant="default"
      size="sm"
      onClick={handleDownload}
      disabled={downloading}
      data-testid="button-download-certificate"
    >
      <Download className="h-3 w-3 mr-1.5" />
      {downloading ? "Preparing..." : "Download certificate"}
    </Button>
  );
}

function fmtTs(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "—";
  // Render in true UTC so the "UTC" label matches the value. date-fns/format
  // would otherwise emit the local timezone with a misleading "UTC" suffix.
  return dt.toISOString().replace("T", " ").replace(/\..*$/, " UTC");
}

function deriveMilestones(env: EnvelopeDetail) {
  const events = [...(env.auditEvents || [])].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );
  const match = (re: RegExp) => events.find((e) => re.test(e.eventType));
  const sentEvt = match(/sent|invitation/i);
  const deliveredEvt = match(/deliver/i);
  const completedEvt = match(/complete/i);
  const otpVerifiedSigner = env.signers
    .filter((s) => s.otpVerifiedAt)
    .sort(
      (a, b) =>
        new Date(a.otpVerifiedAt!).getTime() - new Date(b.otpVerifiedAt!).getTime(),
    )[0];
  const lastSignedSigner = env.signers
    .filter((s) => s.signedAt)
    .sort(
      (a, b) => new Date(b.signedAt!).getTime() - new Date(a.signedAt!).getTime(),
    )[0];
  return [
    { label: "Sent", timestamp: sentEvt?.timestamp ?? env.createdAt, actor: sentEvt?.actorEmail || "—" },
    { label: "Delivered", timestamp: deliveredEvt?.timestamp ?? null, actor: deliveredEvt?.actorEmail || "—" },
    {
      label: "OTP verified",
      timestamp: otpVerifiedSigner?.otpVerifiedAt ?? null,
      actor: otpVerifiedSigner?.email || "—",
    },
    {
      label: "Signed",
      timestamp: lastSignedSigner?.signedAt ?? null,
      actor: lastSignedSigner?.email || "—",
    },
    {
      label: "Completed",
      timestamp:
        (completedEvt?.timestamp ?? null) ||
        (lastSignedSigner?.signedAt ?? null),
      actor: completedEvt?.actorEmail || lastSignedSigner?.email || "—",
    },
  ];
}

function CertificatePanel({ envelope }: CertificatePanelProps) {
  // A certificate is only "available" for envelopes whose signed PDF was
  // produced by the certificate-appending pipeline. We use documentHash as
  // the marker because it is populated atomically with signed_pdf_url by the
  // signing route; legacy envelopes signed before this feature have a
  // signed PDF but no hash, so they correctly fall into the empty state.
  const hasCert = !!envelope.documentHash;
  // Certificate of *Completion* — only meaningful once every signer has
  // signed. Partially-signed envelopes must NOT expose a download button or
  // they'd produce a certificate that misrepresents the envelope state.
  const allSigned =
    (envelope.signers?.length ?? 0) > 0 &&
    envelope.signers.every((s) => !!s.signedAt);
  if (!hasCert) {
    return (
      <div
        className="flex flex-col items-center justify-center py-12 text-center"
        data-testid="certificate-empty"
      >
        <Award className="h-10 w-10 text-muted-foreground/30 mb-3" />
        <p className="text-sm text-muted-foreground">No certificate available</p>
        <p className="text-xs text-muted-foreground/70 mt-1">
          {envelope.signedPdfUrl
            ? "This envelope was signed before completion certificates were generated. The certificate can still be regenerated from the recorded audit trail."
            : "A completion certificate is generated once all signers have signed."}
        </p>
        <div className="mt-3 flex items-center gap-2 flex-wrap justify-center">
          {envelope.signedPdfUrl && (
            <a href={envelope.signedPdfUrl} target="_blank" rel="noopener noreferrer">
              <Button variant="outline" size="sm" data-testid="button-open-signed-pdf-legacy">
                <ExternalLink className="h-3 w-3 mr-1.5" />
                Open signed PDF
              </Button>
            </a>
          )}
          {allSigned && <DownloadCertificateButton envelopeId={envelope.id} />}
        </div>
      </div>
    );
  }

  const milestones = deriveMilestones(envelope);
  const latestSignedAtMs = envelope.signers
    .map((s) => (s.signedAt ? new Date(s.signedAt).getTime() : 0))
    .reduce((a, b) => Math.max(a, b), 0);
  const completedAt = latestSignedAtMs ? new Date(latestSignedAtMs) : null;
  const eventsAsc = [...(envelope.auditEvents || [])].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );

  return (
    <div className="space-y-4" data-testid="certificate-panel">
      <Card>
        <CardContent className="p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h3 className="font-semibold text-base flex items-center gap-2">
                <Award className="h-4 w-4 text-primary" />
                Certificate of Completion
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Mirrors the certificate page appended to the signed PDF.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <a href={envelope.signedPdfUrl!} target="_blank" rel="noopener noreferrer">
                <Button variant="outline" size="sm" data-testid="button-open-signed-pdf-cert">
                  <ExternalLink className="h-3 w-3 mr-1.5" />
                  Open signed PDF
                </Button>
              </a>
              <DownloadCertificateButton envelopeId={envelope.id} />
            </div>
          </div>
          <Separator />
          <div className="grid sm:grid-cols-2 gap-x-6 gap-y-2">
            <InfoRow label="Envelope ID" value={String(envelope.id)} />
            <InfoRow label="Status" value={envelope.status} />
            <InfoRow label="Subject" value={envelope.subject} />
            <InfoRow label="Origin" value={envelope.origin || "local"} />
            <InfoRow label="External Ref" value={envelope.externalRef || "—"} />
            <InfoRow label="Document Pages" value={String(envelope.totalPages)} />
            <InfoRow label="Created" value={fmtTs(envelope.createdAt)} />
            <InfoRow label="Completed" value={fmtTs(completedAt)} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5 space-y-3">
          <h3 className="font-medium text-sm">Milestones</h3>
          <Separator />
          <div className="divide-y">
            {milestones.map((m) => (
              <div
                key={m.label}
                className="grid grid-cols-[120px_1fr_auto] gap-3 py-2 text-sm items-center"
                data-testid={`cert-milestone-${m.label.toLowerCase().replace(/\s+/g, "-")}`}
              >
                <span className="font-medium">{m.label}</span>
                <span className="text-muted-foreground truncate" title={m.actor}>
                  {m.actor}
                </span>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  {fmtTs(m.timestamp)}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5 space-y-3">
          <h3 className="font-medium text-sm">Signer Identity Evidence</h3>
          <Separator />
          <div className="space-y-4">
            {envelope.signers.map((s) => (
              <div
                key={s.id}
                className="rounded-md border p-3 space-y-2"
                data-testid={`cert-signer-${s.id}`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <p className="font-medium text-sm" data-testid={`cert-signer-name-${s.id}`}>
                      {s.fullName}
                    </p>
                    <p className="text-xs text-muted-foreground">{s.email}</p>
                  </div>
                  {s.signedAt ? (
                    <Badge variant="default">
                      <CheckCircle2 className="h-3 w-3 mr-1" />
                      Signed
                    </Badge>
                  ) : (
                    <Badge variant="secondary">
                      <Clock className="h-3 w-3 mr-1" />
                      Pending
                    </Badge>
                  )}
                </div>
                <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                  <InfoRow label="Security level" value="Email + tokenised link, OTP verified" />
                  <InfoRow label="Last viewed" value={fmtTs(s.lastViewedAt)} />
                  <InfoRow label="OTP issued" value={fmtTs(s.otpIssuedAt)} />
                  <InfoRow label="OTP verified" value={fmtTs(s.otpVerifiedAt)} />
                  <InfoRow label="Signed" value={fmtTs(s.signedAt)} />
                  <InfoRow label="IP address" value={s.signerIpAddress || "—"} />
                  <div className="sm:col-span-2">
                    <InfoRow
                      label="User agent"
                      value={s.signerUserAgent || "—"}
                    />
                  </div>
                </div>
                {s.signedAt && (
                  <p className="text-xs text-muted-foreground italic pt-1">
                    Signer typed their name; Archisign rendered it as their signature graphic,
                    which the signer adopted as their electronic signature.
                  </p>
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5 space-y-3">
          <h3 className="font-medium text-sm">Envelope Audit Timeline</h3>
          <Separator />
          {eventsAsc.length === 0 ? (
            <p className="text-sm text-muted-foreground">No audit events recorded.</p>
          ) : (
            <div className="divide-y">
              {eventsAsc.map((ev) => (
                <div
                  key={ev.id}
                  className="grid grid-cols-[1fr_auto] gap-3 py-2 text-sm items-center"
                  data-testid={`cert-audit-${ev.id}`}
                >
                  <div className="min-w-0">
                    <p className="truncate">{ev.eventType}</p>
                    {ev.actorEmail && (
                      <p className="text-xs text-muted-foreground truncate">
                        {ev.actorEmail}
                        {ev.ipAddress ? ` · ${ev.ipAddress}` : ""}
                      </p>
                    )}
                  </div>
                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                    {fmtTs(ev.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5 space-y-3">
          <h3 className="font-medium text-sm flex items-center gap-2">
            <Fingerprint className="h-4 w-4 text-muted-foreground" />
            Document Integrity
          </h3>
          <Separator />
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">SHA-256 (signed body)</Label>
            <code
              className="block break-all text-xs font-mono px-3 py-2 rounded-md bg-muted select-all"
              data-testid="cert-document-hash"
            >
              {envelope.documentHash}
            </code>
            <p className="text-xs text-muted-foreground pt-1">
              This certificate is bound to the signed document by the hash above. Any
              modification to the signed body invalidates this hash.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
