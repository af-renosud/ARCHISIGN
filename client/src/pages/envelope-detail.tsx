import { latestDispatch, uncertain } from "@shared/partnerDispatch";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useParams, useLocation, useSearch } from "wouter";
import { dashboardReturnUrl } from "@/lib/dashboard-navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ArrowLeft, FileText, MessageSquare, Shield, Users, Award } from "lucide-react";
import type { Signer, Contact } from "@shared/schema";
import { type ContactPick, buildSharedEmailMap } from "@/components/ContactCombobox";
import { useState, useMemo } from "react";
import { EnvelopeDetailHeader } from "@/components/envelope-detail/EnvelopeDetailHeader";
import { EnvelopeDetailBanners } from "@/components/envelope-detail/EnvelopeDetailBanners";
import { OverviewTab } from "@/components/envelope-detail/OverviewTab";
import { SignersTab } from "@/components/envelope-detail/SignersTab";
import { CommunicationTab } from "@/components/envelope-detail/CommunicationTab";
import { AuditTab } from "@/components/envelope-detail/AuditTab";
import { EnvelopeDetailDialogs } from "@/components/envelope-detail/EnvelopeDetailDialogs";
import { CertificatePanel } from "@/components/envelope-detail/CertificatePanel";
import { statusConfig, type EnvelopeDetail, apiErrorMessage, parsePlacementReasons } from "@/components/envelope-detail/envelopeDetailShared";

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
        <EnvelopeDetailHeader
          envelope={envelope}
          config={config}
          StatusIcon={StatusIcon}
          navigate={navigate}
          id={id}
          placementNeedsReview={placementNeedsReview}
          setSendMessage={setSendMessage}
          setSendDialogOpen={setSendDialogOpen}
          sendMutation={sendMutation}
          setContinueDialogOpen={setContinueDialogOpen}
          setResendRecipientIds={setResendRecipientIds}
          pendingSigners={pendingSigners}
          setResendDialogOpen={setResendDialogOpen}
          resendMutation={resendMutation}
          setDeleteDialogOpen={setDeleteDialogOpen}
        />

        {envelope.status === "draft" && latestDispatch(envelope.auditEvents ?? []) === uncertain && (
          <section role="alert" className="rounded-lg border border-amber-500 bg-amber-50 p-4 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <p className="font-medium">Invitation delivery is uncertain. Automatic retries are paused.</p>
            <p>Check sent mail and the audit trail before sending manually to avoid a duplicate invitation.</p>
          </section>
        )}
        {envelope.status === "void" && (
          <section className="rounded-lg border bg-muted/40 p-4 text-sm" role="status">
            <p className="font-medium">Cancelled · Signing access revoked</p>
            <p className="mt-1 break-words text-muted-foreground">{envelope.declineReason}</p>
          </section>
        )}
        <EnvelopeDetailBanners
          isArchidocPlacement={isArchidocPlacement}
          placementNeedsReview={placementNeedsReview}
          envelope={envelope}
          navigate={navigate}
          id={id}
          requestPlacementReviewMutation={requestPlacementReviewMutation}
          placementReasons={placementReasons}
          lineage={lineage}
        />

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

          <OverviewTab
            envelope={envelope}
            config={config}
            setActiveTab={setActiveTab}
          />

          <SignersTab
            isDraftEnvelope={isDraftEnvelope}
            addSignerOpen={addSignerOpen}
            newSigner={newSigner}
            setNewSigner={setNewSigner}
            sharedEmailMap={sharedEmailMap}
            envelope={envelope}
            addSignerMutation={addSignerMutation}
            setAddSignerOpen={setAddSignerOpen}
            copySigningLink={copySigningLink}
            toggleReveal={toggleReveal}
            revealedCreds={revealedCreds}
            setSignerToRemove={setSignerToRemove}
            copyValue={copyValue}
            signerToRemove={signerToRemove}
            removeSignerMutation={removeSignerMutation}
          />

          <CommunicationTab
            envelope={envelope}
            replyMessage={replyMessage}
            setReplyMessage={setReplyMessage}
            replyMutation={replyMutation}
          />

          <AuditTab
            envelope={envelope}
          />

          <TabsContent value="certificate" className="mt-4">
            <CertificatePanel envelope={envelope} />
          </TabsContent>
        </Tabs>
      </div>

      <EnvelopeDetailDialogs
        sendDialogOpen={sendDialogOpen}
        sendMutation={sendMutation}
        setSendDialogOpen={setSendDialogOpen}
        setSendMessage={setSendMessage}
        sendMessage={sendMessage}
        deleteDialogOpen={deleteDialogOpen}
        setDeleteDialogOpen={setDeleteDialogOpen}
        setDeleteReason={setDeleteReason}
        deleteReason={deleteReason}
        deleteMutation={deleteMutation}
        resendDialogOpen={resendDialogOpen}
        resendMutation={resendMutation}
        setResendDialogOpen={setResendDialogOpen}
        setResendMessage={setResendMessage}
        setResendRecipientIds={setResendRecipientIds}
        pendingSigners={pendingSigners}
        resendRecipientIds={resendRecipientIds}
        resendMessage={resendMessage}
        continueDialogOpen={continueDialogOpen}
        setContinueDialogOpen={setContinueDialogOpen}
        setContinueSigners={setContinueSigners}
        continueSigners={continueSigners}
        continueMutation={continueMutation}
      />
    </div>
  );
}
