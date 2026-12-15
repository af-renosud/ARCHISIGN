import { CancelledInvitation, useInvitationAccess } from "@/components/cancelled-invitation";
import { useState, useEffect, useRef } from "react";
import { useParams } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { ArrowRight, CheckCircle2, PenTool, MessageSquare, ChevronLeft, FileText, Lock, ShieldCheck, Download, RefreshCw } from "lucide-react";
import type { Signer, Envelope } from "@shared/schema";
import { FittedSignatureText } from "@/components/fitted-signature-text";
import { LockedPageView } from "@/components/locked-page-view";

interface PlacedField {
  id: number;
  type: "initial" | "signature" | "date" | "text";
  pageNumber: number;
  xPos: number;
  yPos: number;
  width: number | null;
  height: number | null;
  value: string | null;
}

type DocumentInfo = {
  envelope: Envelope;
  signer: Signer & { authenticationId?: string | null };
  totalPages: number;
  initialed: number[];
  placedFields?: PlacedField[];
  allSignersSigned?: boolean;
  signerProgress?: { signed: number; total: number };
  signingFlow?: {
    reviewPageNumbers: number[];
    finalPageNumber: number;
    finalPageInitialsRequired: boolean;
    signaturePageNumbers: number[];
  };
};

const actionClass = "bg-[#F97316] border-[#F97316] text-white font-semibold hover:bg-[#ea580c] focus-visible:ring-2 focus-visible:ring-[#0F2C59] focus-visible:ring-offset-2 whitespace-normal h-auto min-h-11 py-3";

function ActionArrow() {
  return <ArrowRight aria-hidden="true" className="h-6 w-6 shrink-0 text-[#F97316]" />;
}

export default function SignerDocument() {
  const { token } = useParams<{ token: string }>();
  const { toast } = useToast();
  const { cancelled, request } = useInvitationAccess(token);
  const [currentPage, setCurrentPage] = useState(1);
  const [queryDialogOpen, setQueryDialogOpen] = useState(false);
  const [queryMessage, setQueryMessage] = useState("");
  const [signDialogOpen, setSignDialogOpen] = useState(false);
  const [locallySigned, setLocallySigned] = useState(false);
  const [documentReady, setDocumentReady] = useState(false);
  const [status, setStatus] = useState("");
  const restoredToken = useRef<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const consentHeadingRef = useRef<HTMLHeadingElement>(null);
  const confirmingRef = useRef(false);

  const [statusCheckedAt, setStatusCheckedAt] = useState<Date | null>(null);
  const [statusCheckFailed, setStatusCheckFailed] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const { data: docInfo, isLoading, isError, refetch } = useQuery<DocumentInfo>({
    queryKey: ["/api/sign", token, "document"],
    queryFn: async () => {
      const res = await request(`/api/sign/${token}/document`, { credentials: "include" });
      if (!res.ok) throw new Error("Unable to load document. Please check your access and try again.");
      return res.json();
    },
    enabled: !!token && !cancelled,
    refetchInterval: cancelled ? false : 15000,
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
  });

  const totalPages = docInfo?.totalPages ?? 0;
  const finalPage = docInfo?.signingFlow?.finalPageNumber ?? totalPages;
  const reviewPages = docInfo?.signingFlow?.reviewPageNumbers
    ?? Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => i + 1);
  const initialed = docInfo?.initialed ?? [];
  const fields = docInfo?.placedFields ?? [];
  const isFinalPage = currentPage === finalPage;
  const pageInitialed = initialed.includes(currentPage);
  const allReviewComplete = reviewPages.every(page => initialed.includes(page));
  const completedReviewCount = reviewPages.filter(page => initialed.includes(page)).length;
  const fixedMode = (docInfo?.envelope.signaturePlacementMode ?? "fixed_bottom_centre") === "fixed_bottom_centre";
  const assignedSignaturePages = docInfo?.signingFlow?.signaturePageNumbers
    ?? fields.filter(field => field.type === "signature").map(field => field.pageNumber);
  const signaturePages = Array.from(new Set(assignedSignaturePages.length ? assignedSignaturePages : [finalPage])).sort((a, b) => a - b);
  const finalInitialsOutstanding = docInfo?.signingFlow?.finalPageInitialsRequired
    ?? (!initialed.includes(finalPage) && fields.some(field => field.type === "initial" && field.pageNumber === finalPage));
  const consentLabel = finalInitialsOutstanding ? "Initial & sign document" : "Agree & sign document";
  const previousPage = reviewPages.filter(page => page < currentPage && initialed.includes(page)).at(-1);

  useEffect(() => {
    if (!docInfo || restoredToken.current === token) return;
    restoredToken.current = token ?? null;
    setLocallySigned(false);
    const pages = docInfo.signingFlow?.reviewPageNumbers
      ?? Array.from({ length: Math.max(0, docInfo.totalPages - 1) }, (_, i) => i + 1);
    setCurrentPage(pages.find(page => !docInfo.initialed.includes(page))
      ?? docInfo.signingFlow?.finalPageNumber ?? docInfo.totalPages);
  }, [docInfo, token]);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [currentPage, isLoading]);

  const advance = (completed: number[]) => {
    const next = reviewPages.find(page => page > currentPage && !completed.includes(page))
      ?? reviewPages.find(page => !completed.includes(page))
      ?? finalPage;
    setCurrentPage(next);
    setStatus(`Page ${currentPage} initialed. Now reviewing page ${next}.`);
  };

  const initialMutation = useMutation({
    mutationFn: async (pageNumber: number) => {
      const res = await request(`/api/sign/${token}/initial`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageNumber }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || "Your initials could not be saved. Please try again.");
      }
      return res.json();
    },
    onSuccess: async (_data, pageNumber) => {
      const result = await refetch();
      // The successful response is evidence of this page's initials even if the refresh fails.
      if (result.isError) {
        setStatus("Your initials were saved, but the document could not refresh. Retry loading before continuing.");
        return;
      }
      advance(result.data?.initialed ?? [...initialed, pageNumber]);
    },
  });

  const queryMutation = useMutation({
    mutationFn: async (message: string) => {
      const res = await request(`/api/sign/${token}/query`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      });
      if (!res.ok) throw new Error("Your question could not be sent. Please try again.");
      return res.json();
    },
    onSuccess: () => {
      setQueryDialogOpen(false);
      setQueryMessage("");
      void refetch();
      toast({ title: "Clarification requested", description: "Your question has been sent to the architect." });
    },
  });

  const signMutation = useMutation({
    mutationFn: async () => {
      const res = await request(`/api/sign/${token}/sign`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledgeFinalPage: true, combineFinalPageInitials: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || "Your signature could not be saved. Please try again.");
      }
      return res.json();
    },
    onSuccess: () => {
      setLocallySigned(true);
      setSignDialogOpen(false);
      void refetch();
      toast({ title: "Your signature is complete" });
    },
    onSettled: () => { confirmingRef.current = false; },
  });

  const checkStatus = async () => {
    setCheckingStatus(true);
    setStatusCheckFailed(false);
    const result = await refetch();
    setCheckingStatus(false);
    if (result.isError) setStatusCheckFailed(true);
    else setStatusCheckedAt(new Date());
  };

  if (cancelled) return <CancelledInvitation />;
  if (isLoading) {
    return <div className="min-h-[100dvh] bg-background p-4" role="status" aria-label="Loading document">
      <div className="max-w-5xl mx-auto space-y-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-[65vh] w-full" /></div>
    </div>;
  }

  if (!docInfo || !totalPages) {
    return <div className="min-h-[100dvh] flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md"><CardContent className="p-8 text-center space-y-4">
        <Lock className="h-10 w-10 text-muted-foreground mx-auto" aria-hidden="true" />
        <h1 className="text-lg font-semibold">Document unavailable</h1>
        <p role="alert" className="text-sm text-muted-foreground">We could not load this document. Check that you have verified your identity, then try again.</p>
        <Button variant="outline" onClick={() => void refetch()}>Retry loading document</Button>
      </CardContent></Card>
    </div>;
  }

  if (docInfo.signer.signedAt || locallySigned) {
    const formattedDate = docInfo.signer.signedAt ? new Date(docInfo.signer.signedAt).toLocaleString("en-GB", {
      day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
    }) : null;
    const downloadReady = docInfo.allSignersSigned === true && !!docInfo.envelope.signedPdfUrl;
    return <div className="min-h-[100dvh] flex items-center justify-center bg-background p-4">
      <div className="w-full max-w-lg space-y-6">
        <div className="border-[3px] border-[#0F2C59] p-6 space-y-3" data-testid="digital-envelope-box">
          <FittedSignatureText text={docInfo.signer.fullName} maxFontSize={18} data-testid="text-script-signature" />
          <div className="border-t border-[#0F2C59] pt-2 space-y-1 text-[#0F2C59] break-words">
            <p className="text-xs font-bold tracking-wide" data-testid="text-digital-envelope-title">DIGITAL ENVELOPE</p>
            <p className="text-xs font-semibold" data-testid="text-signed-by">SIGNED BY: {docInfo.signer.fullName.toUpperCase()}</p>
            <p className="text-xs font-semibold" data-testid="text-date-signed">DATE: {formattedDate?.toUpperCase() ?? "Retrieving signed record"}</p>
            <p className="text-xs font-semibold" data-testid="text-auth-id">AUTHENTICATION: {docInfo.signer.authenticationId || "—"}</p>
          </div>
        </div>
        <Card><CardContent className="p-8 text-center space-y-4">
          <ShieldCheck className="h-12 w-12 text-primary mx-auto" aria-hidden="true" />
          <h1 className="text-xl font-semibold" tabIndex={-1}>Your signature is complete</h1>
          <p className="text-sm text-muted-foreground">You have signed “{docInfo.envelope.subject}”.</p>
          <p className="text-sm text-muted-foreground">No further action is needed from you.</p>
          {downloadReady ? <Button onClick={() => window.open(`/api/sign/${token}/download`, "_blank", "noopener,noreferrer")} data-testid="button-download-signed-pdf">
            <Download className="h-4 w-4 mr-2" />Download signed copy
          </Button> : <>
            <p className="text-sm text-muted-foreground">{docInfo.allSignersSigned ? "The signed copy is being prepared." : "A signed copy will be available here once everyone has signed and the file is ready."}</p>
            {docInfo.signerProgress && docInfo.signerProgress.total > 0 && <p className="text-sm font-medium" data-testid="text-signer-progress">
              {docInfo.signerProgress.signed} of {docInfo.signerProgress.total} {docInfo.signerProgress.total === 1 ? "signer has" : "signers have"} signed.
            </p>}
            <Button variant="outline" disabled={checkingStatus} onClick={checkStatus} data-testid="button-check-status">
              <RefreshCw className={`h-4 w-4 mr-2${checkingStatus ? " animate-spin" : ""}`} aria-hidden="true" />
              {checkingStatus ? "Checking…" : "Check document status"}
            </Button>
            <p className="text-xs text-muted-foreground" role="status" aria-live="polite" data-testid="text-status-checked">
              {statusCheckFailed ? "We could not check the status just now. Please try again."
                : statusCheckedAt ? `Status checked at ${statusCheckedAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.` : ""}
            </p>
          </>}
        </CardContent></Card>
      </div>
    </div>;
  }

  const renderPage = (page: number, trackReady = false) => <LockedPageView
    key={page}
    pdfUrl={docInfo.envelope.originalPdfUrl!}
    pageNumber={page}
    fields={fields.filter(field => field.pageNumber === page && (!fixedMode || field.type !== "signature"))}
    signerFullName={docInfo.signer.fullName}
    initialPlaced={initialed.includes(page)}
    signaturePlaced={false}
    showFixedBottomSignaturePlaceholder={fixedMode && signaturePages.includes(page)}
    onReadyChange={trackReady ? setDocumentReady : undefined}
  />;

  return <div className="min-h-[100dvh] bg-background">
    <div className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur-sm">
      <div className="max-w-5xl mx-auto flex items-center justify-between gap-3 p-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <FileText className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h1 className="text-sm font-semibold break-words" data-testid="text-doc-subject">{docInfo.envelope.subject}</h1>
            <p className="text-xs text-muted-foreground">Signing as {docInfo.signer.fullName}</p>
          </div>
        </div>
        <Badge variant="secondary" data-testid="badge-initial-progress">{completedReviewCount}/{reviewPages.length} review pages initialed</Badge>
      </div>
    </div>

    <main className="max-w-5xl mx-auto p-4 space-y-4">
      <div className="sr-only" role="status" aria-live="polite">{status}</div>
      <section className="rounded-lg border bg-muted/40 px-4 py-4" aria-labelledby="review-heading" data-testid="wizard-instruction-box">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Review &amp; sign</p>
          <span className="text-xs text-muted-foreground" data-testid="text-page-indicator">Page {currentPage} of {totalPages}</span>
        </div>
        <h2 id="review-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold mt-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded" data-testid="text-step-label">
          {isFinalPage ? "Review the final page" : `Review page ${currentPage}`}
        </h2>
        <p className="text-sm text-muted-foreground mt-1" data-testid="text-step-instruction">
          {isFinalPage
            ? "Read this page, then review your signature and give consent. Signing acknowledges this final page; there is no separate initialing step."
            : pageInitialed ? "Your initials on this page are saved. Continue when you are ready."
              : "Read this page, then select Initial page & continue to save your initials and open the next page."}
        </p>
        {isFinalPage && <p className="text-xs text-muted-foreground mt-2">
          Signature {signaturePages.length === 1 ? "location" : "locations"}: {signaturePages.length ? `page${signaturePages.length > 1 ? "s" : ""} ${signaturePages.join(", ")}` : "as specified in the document"}.
          {finalInitialsOutstanding && " Your explicit final-page initials will be added together with your signature, only after consent."}
        </p>}
      </section>

      {previousPage !== undefined && <Button variant="ghost" size="sm" disabled={initialMutation.isPending} onClick={() => { setCurrentPage(previousPage); initialMutation.reset(); }} data-testid="button-prev-page">
        <ChevronLeft className="h-4 w-4 mr-1" />Previous initialed page
      </Button>}

      <Card><CardContent className="p-2 sm:p-4">
        {docInfo.envelope.originalPdfUrl ? renderPage(currentPage, true) : <div className="min-h-64 p-8 flex flex-col items-center justify-center gap-3 text-center">
          <FileText className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm text-muted-foreground" role="alert">No PDF is attached. Request clarification before signing.</p>
        </div>}
      </CardContent></Card>

      {initialMutation.isError && <p role="alert" className="text-sm text-destructive">{initialMutation.error.message}</p>}
      {isError && <div role="alert" className="text-sm text-destructive flex flex-wrap items-center gap-3">
        The document could not refresh. Please retry before continuing.
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Retry loading</Button>
      </div>}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-4 pb-6" data-testid="action-buttons-row">
        <Button variant="ghost" onClick={() => { queryMutation.reset(); setQueryDialogOpen(true); }} data-testid="button-request-clarification">
          <MessageSquare className="h-4 w-4 mr-2" />Request clarification
        </Button>
        {docInfo.envelope.originalPdfUrl && <div className="flex items-center justify-end gap-2">
          <ActionArrow />
          <Button className={`${actionClass} flex-1 sm:flex-none`} disabled={initialMutation.isPending || isError || !documentReady}
            aria-describedby="text-step-instruction"
            data-testid={isFinalPage ? "button-final-sign" : `button-initial-page-${currentPage}`}
            onClick={() => {
              if (isFinalPage) {
                if (!allReviewComplete) { setCurrentPage(reviewPages.find(page => !initialed.includes(page))!); return; }
                signMutation.reset(); setSignDialogOpen(true);
              } else if (pageInitialed) advance(initialed);
              else if (!initialMutation.isPending) initialMutation.mutate(currentPage);
            }}>
            <PenTool className="h-4 w-4 mr-2 shrink-0" aria-hidden="true" />
            {initialMutation.isPending ? "Saving initials…" : isFinalPage ? "Review & sign document" : pageInitialed ? "Continue review" : "Initial page & continue"}
          </Button>
        </div>}
      </div>
    </main>

    <Dialog open={queryDialogOpen} onOpenChange={open => { if (!queryMutation.isPending) setQueryDialogOpen(open); }}>
      <DialogContent><DialogHeader>
        <DialogTitle>Request clarification</DialogTitle>
        <DialogDescription>Ask the architect about this document. Your progress is saved; you do not need to sign until you are ready.</DialogDescription>
      </DialogHeader>
        <label htmlFor="clarification-message" className="text-sm font-medium">Your question</label>
        <Textarea id="clarification-message" value={queryMessage} onChange={event => setQueryMessage(event.target.value)} rows={4} data-testid="input-query-message" />
        {queryMutation.isError && <p role="alert" className="text-sm text-destructive">{queryMutation.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={queryMutation.isPending} onClick={() => setQueryDialogOpen(false)} data-testid="button-cancel-query">Cancel</Button>
          <Button disabled={!queryMessage.trim() || queryMutation.isPending} onClick={() => queryMutation.mutate(queryMessage.trim())} data-testid="button-send-query">{queryMutation.isPending ? "Sending…" : "Send question"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={signDialogOpen} onOpenChange={open => { if (!signMutation.isPending) setSignDialogOpen(open); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" onOpenAutoFocus={event => {
        event.preventDefault();
        consentHeadingRef.current?.focus();
      }}>
        <DialogHeader><DialogTitle ref={consentHeadingRef} tabIndex={-1}>Confirm your signature</DialogTitle>
          <DialogDescription>Signing “{docInfo.envelope.subject}” is legally binding and cannot be undone.</DialogDescription>
        </DialogHeader>
        <div className="border-2 border-[#0F2C59] rounded-lg p-4">
          <FittedSignatureText text={docInfo.signer.fullName} maxFontSize={18} className="text-center" data-testid="text-confirm-signature-preview" />
        </div>
        <dl className="rounded-md bg-muted p-4 space-y-2 text-sm">
          <div><dt className="text-muted-foreground">Signer</dt><dd className="font-medium break-words">{docInfo.signer.fullName}</dd></div>
          <div><dt className="text-muted-foreground">Review pages initialed</dt><dd>{completedReviewCount} of {reviewPages.length}</dd></div>
          <div><dt className="text-muted-foreground">Signature locations</dt><dd>Page{signaturePages.length > 1 ? "s" : ""} {signaturePages.join(", ") || "as specified"}{fixedMode ? " · bottom centre" : " · all assigned signature fields"}</dd></div>
        </dl>
        {signaturePages.map(page => <details key={page} className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">View signature location{fields.filter(field => field.type === "signature" && field.pageNumber === page).length > 1 ? "s" : ""} on page {page}</summary>
          <div className="mt-3">{renderPage(page)}</div>
        </details>)}
        <p className="text-sm" id="signature-consent">
          By selecting <strong>{consentLabel}</strong>, I confirm that I have reviewed the whole document, including final page {finalPage}, and agree to apply my electronic signature at all locations listed above.
          {finalInitialsOutstanding && " I also consent to apply my initials to the required fields on the final page in this same action."}
        </p>
        {signMutation.isError && <p role="alert" className="text-sm text-destructive">{signMutation.error.message}</p>}
        {signMutation.isPending && <p role="status" className="text-sm text-muted-foreground">Saving your signature. Please keep this document open.</p>}
        <DialogFooter className="gap-3">
          <Button variant="outline" disabled={signMutation.isPending} onClick={() => setSignDialogOpen(false)} data-testid="button-cancel-sign">Back to document</Button>
          <div className="flex items-center gap-2">
            <ActionArrow />
            <Button className={`${actionClass} flex-1`} aria-describedby="signature-consent"
              disabled={signMutation.isPending || !allReviewComplete} data-testid="button-confirm-sign"
              onClick={() => {
                if (confirmingRef.current || !allReviewComplete || !isFinalPage) return;
                confirmingRef.current = true;
                signMutation.mutate();
              }}>{signMutation.isPending ? "Signing…" : consentLabel}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
