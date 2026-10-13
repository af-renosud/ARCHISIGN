import "./_group.css";
import "./CompactReview.css";
import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { ArrowLeft, FileText, CheckCircle2, SendHorizonal, Trash2, Users, MessageSquare, Shield, Award, ExternalLink, Download, ChevronLeft, ChevronRight, X, BookOpen } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./_shared/ui/tabs";

// Copied fixture and envelope structure from Current.tsx; no live integration.
const demoPdfUrl = `${import.meta.env.BASE_URL}documents/document-review-demo.pdf`;
const envelope = {
  subject: "DEMO — Sample document approval",
  externalRef: "DEMO-2026-001",
  status: "signed",
  totalPages: 3,
  webhookUrl: null,
  createdAt: "2026-01-12T09:00:00",
  updatedAt: "2026-01-14T14:30:00",
  originalPdfUrl: demoPdfUrl,
  signedPdfUrl: demoPdfUrl,
  communicationLogs: [{ id: 1 }, { id: 2 }],
  auditEvents: [
    { id: 1, eventType: "Sent for signing", timestamp: "2026-01-12T10:00:00" },
    { id: 2, eventType: "Invitations resent", timestamp: "2026-01-13T11:00:00" },
  ],
  signers: [{ id: 1, lastViewedAt: "2026-01-14T14:00:00", signedAt: "2026-01-14T14:30:00" }],
};
type PreviewState = "ready" | "loading" | "error";
type Version = "signed" | "original";
const date = (value: string) => format(new Date(value), "MMM d, yyyy · h:mm a");

export function CompactReview() {
  const params = new URLSearchParams(window.location.search);
  const originalOnly = params.get("document") === "original";
  const noDocument = params.get("document") === "none";
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("overview");
  const [list, setList] = useState(false);
  const [version, setVersion] = useState<Version>(originalOnly ? "original" : "signed");
  const [reader, setReader] = useState(params.get("reader") === "1" && !noDocument);
  const [state, setState] = useState<PreviewState>(params.get("state") === "loading" ? "loading" : params.get("state") === "error" ? "error" : "ready");
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const dialog = useRef<HTMLDialogElement>(null);
  const readButton = useRef<HTMLButtonElement>(null);
  const paperArea = useRef<HTMLDivElement>(null);
  const initialRead = useRef(true);
  const stub = (action: string) => setNotice(`${action}: preview only. No account is connected; nothing has been sent or deleted.`);
  const selectedUrl = version === "signed" ? envelope.signedPdfUrl : envelope.originalPdfUrl;
  const versionLabel = version === "signed" ? "Signed" : "Original";
  useEffect(() => {
    if (reader && !dialog.current?.open) dialog.current?.showModal();
    if (!reader && dialog.current?.open) dialog.current?.close();
    if (!reader && !initialRead.current) readButton.current?.focus();
    initialRead.current = false;
  }, [reader]);
  useEffect(() => { paperArea.current?.scrollTo({ top: 0, left: 0 }); }, [page]);
  const versions = () => <div className="cr-version" role="group" aria-label="Document version">
    {!originalOnly && <button type="button" aria-pressed={version === "signed"} onClick={() => setVersion("signed")}>Signed</button>}
    <button type="button" aria-pressed={version === "original"} onClick={() => setVersion("original")}>Original</button>
  </div>;
  const pdfActions = () => <div className="cr-links">
    <a href={selectedUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open ${versionLabel} sample PDF in new tab`}><ExternalLink />Open / Print PDF</a>
    <a href={selectedUrl} download={`DEMO-2026-001-${version}.pdf`}><Download />Download PDF</a>
  </div>;
  const previewControl = () => <label className="cr-state">Preview state
    <select value={state} onChange={(event) => setState(event.target.value as PreviewState)} aria-label="Simulated reader state">
      <option value="ready">Ready</option><option value="loading">Loading</option><option value="error">Failure</option>
    </select>
  </label>;

  return <div className="document-review-extraction compact-review">
    <header className="cr-brandbar"><div className="cr-brand"><span className="cr-mark"><FileText aria-hidden="true" /></span>ArchiSign</div><span className="cr-prototype">UI prototype · fictional DEMO data</span></header>
    <main className="cr-main">
      {list ? <>
        <button className="cr-back" onClick={() => setList(false)}><ArrowLeft />Return to selected envelope</button>
        <div className="cr-heading"><div><h1>Filtered envelopes</h1><p className="cr-small">Local return demonstration · no dashboard routing</p></div></div>
        <div className="cr-links"><span className="cr-status">Status: Signed</span><span className="cr-status">Search: DEMO-2026-001</span><span className="cr-status">Sort: Last updated</span></div>
        <button className="cr-panel cr-list-card" onClick={() => setList(false)}><div className="cr-meta"><CheckCircle2 />Selected envelope · {envelope.externalRef}</div><h2 style={{ marginTop: 14, marginBottom: 8 }}>{envelope.subject}</h2><div className="cr-small">Jan 14, 2026 · 3 pages · Return to {versionLabel.toLowerCase()} document and {tab} tab</div></button>
      </> : <>
        <button className="cr-back" onClick={() => setList(true)} data-testid="button-back-detail"><ArrowLeft aria-hidden="true" />Back to filtered list</button>
        <span className="cr-context">Signed · “DEMO-2026-001” · last updated</span>
        <div className="cr-heading"><div>
          <h1 data-testid="text-envelope-subject">{envelope.subject}</h1>
          <div className="cr-meta"><span className="cr-status" data-testid="badge-envelope-detail-status"><CheckCircle2 />Signed</span><span>Ref: {envelope.externalRef}</span><span>Created Jan 12, 2026</span></div>
        </div><div className="cr-workflow"><button className="cr-button" onClick={() => stub("Send for Further Signature")}><SendHorizonal />Send for Further Signature</button><button className="cr-button cr-danger" aria-label="Delete envelope" onClick={() => stub("Delete envelope")}><Trash2 /></button></div></div>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="cr-tabs" aria-label="Envelope sections">
            <TabsTrigger value="overview"><FileText />Overview</TabsTrigger>
            <TabsTrigger value="signers"><Users />Signers</TabsTrigger>
            <TabsTrigger value="communication"><MessageSquare />Communication<span className="cr-count">2</span></TabsTrigger>
            <TabsTrigger value="audit"><Shield />Audit Trail</TabsTrigger>
            <TabsTrigger value="certificate"><Award />Certificate</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="cr-overview">
            <div className="cr-summary">
              <section className="cr-panel"><h2>Document Info</h2>
                <InfoRow label="Subject" value={envelope.subject} /><InfoRow label="Reference" value={envelope.externalRef} /><InfoRow label="Total Pages" value={String(envelope.totalPages)} /><InfoRow label="Status" value="Signed (demo fixture)" />
              </section>
              <section className="cr-panel"><h2>Timeline</h2>
                <InfoRow label="Created" value={date(envelope.createdAt)} />
                {envelope.auditEvents.map(event => <InfoRow key={event.id} label={event.eventType === "Sent for signing" ? "Sent" : "Resent"} value={date(event.timestamp)} />)}
                <InfoRow label="Last Viewed" value={date(envelope.signers[0].lastViewedAt)} /><InfoRow label="Signed / Updated" value={date(envelope.updatedAt)} />
              </section>
            </div>
            <section className="cr-panel cr-document" aria-label="Document">
              <div className="cr-doc-icon"><FileText /></div>
              <div className="cr-doc-body"><h2>{noDocument ? "No document available" : `${versionLabel} document`}</h2>
                <div className="cr-small">{noDocument ? "This demo state has no attached PDF." : `3 pages · ${version === "signed" ? "Completed version (demo)" : "Before signing (demo)"}`}</div>
                {!noDocument && versions()}
                <div className="cr-small">{noDocument ? "Envelope information remains available above." : "Both versions use the same sample PDF in this prototype."}</div>
              </div>
              {!noDocument && <div className="cr-doc-actions"><button ref={readButton} className="cr-button cr-primary" onClick={() => setReader(true)}><BookOpen />Read {versionLabel.toLowerCase()} document</button>{pdfActions()}</div>}
            </section>
            <div className="cr-certificate"><div className="cr-cert-title"><Award /><div>Signing certificate<div className="cr-small" style={{ fontWeight: 400 }}>Separate from the document · demo only</div></div></div><button className="cr-link" onClick={() => setTab("certificate")}>View certificate details<ChevronRight /></button></div>
          </TabsContent>
          <TabsContent value="signers" className="cr-tab-panel"><section className="cr-panel"><h2>Signers · 1</h2><InfoRow label="Signer" value="Demo signer #1 (no identity supplied)" /><InfoRow label="Last Viewed" value={date(envelope.signers[0].lastViewedAt)} /><InfoRow label="Signed" value={`${date(envelope.signers[0].signedAt)} · fixture only`} /><p className="cr-small">Names, signing credentials and invitations are not connected in this prototype.</p></section></TabsContent>
          <TabsContent value="communication" className="cr-tab-panel"><section className="cr-panel"><h2>Communication · 2 demo records</h2><InfoRow label="Record #1" value="Signing invitation · Jan 12, 2026" /><InfoRow label="Record #2" value="Invitation reminder · Jan 13, 2026" /><p className="cr-small">Illustrative labels based on the fixture timeline. Message contents and delivery evidence are unavailable.</p><button className="cr-button" onClick={() => stub("Reply")}>Reply (demo)</button></section></TabsContent>
          <TabsContent value="audit" className="cr-tab-panel"><section className="cr-panel"><h2>Audit Trail</h2>{envelope.auditEvents.map(event => <InfoRow key={event.id} label={event.eventType} value={date(event.timestamp)} />)}<p className="cr-small">Fixture events only. This is not a verified audit record.</p></section></TabsContent>
          <TabsContent value="certificate" className="cr-tab-panel"><section className="cr-panel"><h2>Signing certificate</h2><InfoRow label="Envelope reference" value={envelope.externalRef} /><InfoRow label="Fixture completion" value={date(envelope.signers[0].signedAt)} /><p className="cr-small">A production certificate would be a separate evidence file. No authentic certificate is supplied here; the sample document PDF is not a certificate.</p><button className="cr-button" disabled><Download />Certificate download unavailable in demo</button></section></TabsContent>
        </Tabs>
        <footer className="cr-footer"><p className="cr-small">Demo document, not legally signed · no live account connected</p>{previewControl()}</footer>
        {notice && <div className="cr-notice" role="status">{notice}</div>}
      </>}
    </main>
    <dialog ref={dialog} className="cr-reader" aria-labelledby="cr-reader-title" aria-describedby="cr-reader-description" onCancel={() => setReader(false)} onClose={() => setReader(false)}>
      <div className="cr-reader-layout">
        <header className="cr-reader-head"><div><h2 id="cr-reader-title">{versionLabel} document · {envelope.externalRef}</h2><div className="cr-small" id="cr-reader-description">Illustrative HTML reader · not the sample PDF or legal evidence</div></div><button autoFocus className="cr-button" onClick={() => setReader(false)} aria-label="Close reader and return to envelope"><X />Close reader</button></header>
        <div className="cr-tools">{versions()}<div className="cr-page-tools"><button className="cr-button" disabled={page === 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft /></button><span aria-live="polite">Page {page} of 3</span><button className="cr-button" disabled={page === 3} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight /></button><select className="cr-zoom" aria-label="Reader zoom" value={zoom} onChange={event => setZoom(Number(event.target.value))}><option value={100}>100%</option><option value={125}>125%</option><option value={150}>150%</option></select></div>{pdfActions()}</div>
        <div className="cr-paper-area" ref={paperArea}>
          {state === "loading" ? <div className="cr-paper" style={{ width: "min(100%, 700px)" }} role="status"><p className="cr-small">Simulated loading · document preview</p><div className="cr-skeleton" /><div className="cr-skeleton" /><div className="cr-skeleton" /><div className="cr-skeleton" /><button className="cr-button" onClick={() => setState("ready")}>Finish demo loading</button></div> : state === "error" ? <div className="cr-fallback" role="alert"><FileText /><h2>Reader preview unavailable</h2><p className="cr-small">Simulated failure. Your envelope and selected version are unchanged. You can still open the sample PDF.</p><button className="cr-button cr-primary" onClick={() => setState("ready")}>Retry preview</button>{pdfActions()}</div> : <article className="cr-paper" style={{ width: zoom === 100 ? "min(100%, 700px)" : `${700 * zoom / 100}px`, fontSize: `${15 * zoom / 100}px` }} aria-label={`Illustrative ${versionLabel} page ${page}`}>
            <div className="cr-paper-top"><strong>ARCHISIGN / DEMO</strong><span>{envelope.externalRef}</span></div>
            <h3>{page === 1 ? "Sample document approval" : page === 2 ? "Review notes" : "Approval record"}</h3>
            <div className="cr-small">ILLUSTRATIVE CONTENT · {versionLabel.toUpperCase()} VERSION</div>
            {page === 1 ? <><p>This sample approval document demonstrates a readable review experience for office staff. It is fictional and is not a rendering of the linked sample PDF.</p><h4>01 / Document scope</h4><p>The approval relates to the document reference shown below. Review the document and its accompanying notes before returning to the envelope record.</p><div className="cr-paper-table"><div><span>Reference</span><strong>{envelope.externalRef}</strong></div><div><span>Document length</span><span>3 pages</span></div><div><span>Selected version</span><span>{versionLabel} · demo</span></div></div><h4>02 / Review basis</h4><p>Read all three pages. Signing details, communication and the audit trail remain in their separate envelope tabs.</p></> : page === 2 ? <><p>This page demonstrates page navigation without shrinking the document to a thumbnail.</p><h4>03 / Review notes</h4><p>Confirm the reference, check the selected version and review the scope of approval. The original and signed selectors retain the current page so the review context is not lost.</p><p>No technical drawings, project instructions or contractual terms are represented by this illustrative fixture.</p></> : <><p>This approval record is illustrative only. It must not be used as evidence of a signature or a completed approval.</p><h4>04 / Completion details</h4><div className="cr-paper-table"><div><span>Version</span><span>{versionLabel}</span></div><div><span>Demo signer</span><span>Signer #1</span></div><div><span>Fixture timestamp</span><span>Jan 14, 2026 · 2:30 pm</span></div></div><p>{version === "signed" ? "Signed state is simulated; no authentic signature is shown." : "Original version: no signature or completion evidence."}</p></>}
            <div className="cr-paper-note">Illustrative HTML · page {page} of 3 · sample PDF available through Open / Print PDF</div>
          </article>}
        </div>
        <footer className="cr-reader-foot"><span className="cr-small">HTML illustration · PDF opens in a new tab for printing</span>{previewControl()}</footer>
      </div>
    </dialog>
  </div>;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return <div className="cr-info"><span>{label}</span><span>{value}</span></div>;
}
