import "./_group.css";
import "./ListReview.css";
import { useRef, useState } from "react";
import { format } from "date-fns";
import { ArrowLeft, FileText, CheckCircle2, SendHorizonal, Trash2, Users, MessageSquare, Shield, Award, ExternalLink, Search, Building2, X, Download, Maximize2, ChevronLeft, ChevronRight, Minus, Plus, PanelRight, Eye } from "lucide-react";
import { Button } from "./_shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./_shared/ui/tabs";

// Copied baseline fixture from Current.tsx. All file variants intentionally use the same sample PDF.
const demoPdfUrl = `${import.meta.env.BASE_URL}documents/document-review-demo.pdf`;
const envelope = {
  subject: "DEMO — Sample document approval", externalRef: "DEMO-2026-001", status: "signed",
  totalPages: 3, webhookUrl: null, createdAt: "2026-01-12T09:00:00", updatedAt: "2026-01-14T14:30:00",
  originalPdfUrl: demoPdfUrl, signedPdfUrl: demoPdfUrl,
  communicationLogs: [{ id: 1 }, { id: 2 }],
  auditEvents: [
    { id: 1, eventType: "Sent for signing", timestamp: "2026-01-12T10:00:00" },
    { id: 2, eventType: "Invitations resent", timestamp: "2026-01-13T11:00:00" },
  ],
  signers: [{ id: 1, lastViewedAt: "2026-01-14T14:00:00", signedAt: "2026-01-14T14:30:00" }],
};
const fixtures = [
  { ...envelope, id: 1, partner: "Demo reviewer" },
  { ...envelope, id: 2, subject: "DEMO — Sample layout approval", externalRef: "DEMO-2026-002", partner: "Demo reviewer", updatedAt: "2026-01-13T16:20:00" },
  { ...envelope, id: 3, subject: "DEMO — Sample access approval", externalRef: "DEMO-2026-003", partner: "Demo reviewer", updatedAt: "2026-01-13T10:15:00" },
  { ...envelope, id: 4, subject: "DEMO — Sample revision review", externalRef: "DEMO-2026-004", status: "viewed", signedPdfUrl: "", partner: "Demo consultant" },
  { ...envelope, id: 5, subject: "DEMO — Sample specification", externalRef: "DEMO-2026-005", status: "draft", signedPdfUrl: "", partner: "Demo consultant" },
];
const statuses = ["draft", "sent", "viewed", "queried", "signed", "declined"];
const tabs = [
  { id: "overview", label: "Overview", icon: FileText },
  { id: "signers", label: "Signers", icon: Users },
  { id: "communication", label: "Communication", icon: MessageSquare },
  { id: "audit", label: "Audit Trail", icon: Shield },
  { id: "certificate", label: "Certificate", icon: Award },
];

export function ListReview() {
  const [selected, setSelected] = useState<number | null>(1);
  const [lastSelected, setLastSelected] = useState(1);
  const [project, setProject] = useState("");
  const [partner, setPartner] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("signed");
  const [tab, setTab] = useState("overview");
  const [version, setVersion] = useState("signed");
  const [reader, setReader] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [notice, setNotice] = useState("");
  const rowRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const item = fixtures.find(f => f.id === selected) || fixtures[0];
  const visible = fixtures.filter(f =>
    (statusFilter === "all" || f.status === statusFilter) &&
    `${f.subject} ${f.externalRef}`.toLowerCase().includes(project.toLowerCase()) &&
    f.partner.toLowerCase().includes(partner.toLowerCase()) &&
    `${f.subject} ${f.externalRef} ${f.partner}`.toLowerCase().includes(query.toLowerCase()),
  );
  const stub = (action: string) => setNotice(`${action}: prototype only. No envelope was changed and no message was sent.`);
  const reset = () => { setProject(""); setPartner(""); setQuery(""); setStatusFilter("signed"); };
  const select = (id: number) => {
    const next = fixtures.find(f => f.id === id)!;
    setSelected(id); setLastSelected(id); setVersion(next.signedPdfUrl ? "signed" : "original"); setTab("overview"); setPage(1); setNotice("");
  };
  const close = () => {
    setSelected(null);
    setNotice("Returned to filtered list. Your searches and status filter are unchanged.");
    requestAnimationFrame(() => rowRefs.current[lastSelected]?.focus());
  };
  const returnToPreview = () => { setReader(false); setNotice("Document closed. Your selection, document version and list filters are preserved."); };
  const fileUrl = version === "signed" ? item.signedPdfUrl : item.originalPdfUrl;
  const fileLinks = (
    <div className="lr-file-links">
      <a href={fileUrl} target="_blank" rel="noopener noreferrer" title="Open sample PDF in browser; use its print command"><ExternalLink />Open / print PDF</a>
      <a href={fileUrl} download={`DEMO-${item.externalRef}-${version}.pdf`}><Download />Download</a>
    </div>
  );
  const versionSwitch = (
    <div className="lr-version" aria-label="Document version">
      <button disabled={!item.signedPdfUrl} aria-pressed={version === "signed"} onClick={() => { setVersion("signed"); setPage(1); }}>Signed PDF</button>
      <button aria-pressed={version === "original"} onClick={() => { setVersion("original"); setPage(1); }}>Original PDF</button>
    </div>
  );
  return (
    <div className={`document-review-extraction lr ${selected !== null ? "lr-selected" : ""}`}>
      <header className="lr-top"><div className="lr-brand"><Building2 />ArchiSign</div><span className="lr-top-note">Office workspace · Document investigation</span></header>
      <div className="lr-prototype">UI prototype · fictional DEMO data · sample PDF, not legally signed · no live account</div>
      {reader ? (
        <main className="lr-reader">
          <div className="lr-reader-head">
            <Button variant="outline" onClick={returnToPreview}><ArrowLeft />Back to document & results</Button>
            <h2>{item.subject}</h2><Status status={item.status} />
          </div>
          <div className="lr-reader-toolbar">
            {versionSwitch}
            <div className="lr-page-controls">
              <button aria-label="Previous illustrative page" disabled={page === 1} onClick={() => setPage(p => p - 1)}><ChevronLeft /></button>
              <span>Page {page} of {item.totalPages}</span>
              <button aria-label="Next illustrative page" disabled={page === item.totalPages} onClick={() => setPage(p => p + 1)}><ChevronRight /></button>
              <button aria-label="Zoom out" disabled={zoom <= 100} onClick={() => setZoom(z => z - 10)}><Minus /></button>
              <span>{zoom}%</span>
              <button aria-label="Zoom in" disabled={zoom >= 150} onClick={() => setZoom(z => z + 10)}><Plus /></button>
            </div>
            {fileLinks}
          </div>
          <div className="lr-preview-note">Illustrative HTML reader, not the PDF contents. Zoom changes reading size. Use Open / print PDF for the actual sample file.</div>
          <div className="lr-reader-stage" tabIndex={0} aria-label="Scrollable illustrative document">
            <article className="lr-paper" style={{ width: 690 * zoom / 100, fontSize: 15 * zoom / 100 }}>
              <div className="lr-paper-label">Illustrative sample · {version} view · {item.externalRef}</div>
              <h3>{page === 1 ? "Document approval" : page === 2 ? "Scope of review" : "Approval record"}</h3>
              <p>{item.subject}</p>
              <h4>{page === 1 ? "01 / Review summary" : page === 2 ? "02 / Review notes" : "03 / Completion summary"}</h4>
              <p>This illustrative document demonstrates a comfortable reading view for an architectural approval. It is not a project instruction, a legally signed agreement or a reproduction of the sample PDF.</p>
              <p>{page === 1 ? "The office review brings together the document reference, review history and approval status. Check the selected document version before opening or downloading the file." : page === 2 ? "Confirm that the reference matches the intended issue. Record any coordination questions before requesting further signatures. The prototype does not send invitations or save notes." : "The fixture marks this envelope as signed for interface testing only. No authentic signature or completion certificate is provided in this prototype."}</p>
              <h4>Reference and context</h4>
              <p>Reference: {item.externalRef}<br />Created: January 12, 2026<br />Document version: {version === "signed" ? "Signed (demo only)" : "Original"}</p>
              <h4>Office review</h4>
              <p>Return to the document panel to review signers, communication and the audit trail. Your filtered results remain available, without repeating the search.</p>
              <div className="lr-paper-footer">ILLUSTRATIVE — NOT FOR CONSTRUCTION OR LEGAL USE · Page {page} of 3</div>
            </article>
          </div>
        </main>
      ) : (
        <main className="lr-main">
          <div className="lr-heading"><div><h1>Sign-Off Dashboard</h1><p className="lr-sub">Find an envelope. Check the details. Keep your place.</p></div>
            <div className="lr-stats">
              <button className="lr-stat" aria-pressed={statusFilter === "all"} onClick={() => { reset(); setStatusFilter("all"); }}>All envelopes <strong>5</strong></button>
              <button className="lr-stat" aria-pressed={statusFilter === "viewed"} onClick={() => { reset(); setStatusFilter("viewed"); }}>Awaiting signature <strong>1</strong></button>
              <button className="lr-stat" aria-pressed={statusFilter === "signed"} onClick={reset}>Completed <strong>3</strong></button>
            </div>
          </div>
          <div className="lr-searches">
            <label className="lr-field">Project / reference<div className="lr-input"><Building2 /><input placeholder="Search by project…" value={project} onChange={e => setProject(e.target.value)} /></div></label>
            <label className="lr-field">Partner<div className="lr-input"><Users /><input placeholder="Search by partner…" value={partner} onChange={e => setPartner(e.target.value)} /></div></label>
            <label className="lr-field">General search<div className="lr-input"><Search /><input placeholder="Search documents…" value={query} onChange={e => setQuery(e.target.value)} /></div></label>
            <label className="lr-field">Envelope status<div className="lr-input"><select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="all">All statuses</option>{statuses.map(s => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select></div></label>
          </div>
          {notice && <div className="lr-notice" role="status">{notice}<button className="lr-icon" aria-label="Dismiss message" onClick={() => setNotice("")}><X /></button></div>}
          <div className="lr-workspace">
            <section className="lr-list" aria-label="Filtered envelopes">
              <div className="lr-list-head"><strong>{visible.length} {visible.length === 1 ? "result" : "results"}</strong><span>Newest first</span><button className="lr-reset" onClick={reset}>Reset filters</button></div>
              {visible.map(f => <button key={f.id} ref={el => { rowRefs.current[f.id] = el; }} className="lr-row" aria-pressed={selected === f.id} onClick={() => select(f.id)}>
                <div className="lr-row-title"><FileText /><span>{f.subject}</span></div>
                <div className="lr-row-meta"><span className="lr-row-ref">{f.externalRef}</span><Status status={f.status} /></div>
                <div className="lr-row-meta" style={{ marginTop: 9 }}><span>{f.partner}</span><span>{format(new Date(f.updatedAt), "MMM d, yyyy")}</span></div>
              </button>)}
              {!visible.length && <div className="lr-empty"><Search /><h3>No envelopes match</h3><p>Try a different reference or include another status.</p><button className="lr-reset" onClick={reset}>Reset filters</button></div>}
              <div className="lr-list-foot">Select a result for a quick review.<br />Your search stays here when you open a document.</div>
            </section>
            {selected === null ? <section className="lr-preview lr-empty"><PanelRight /><h3>Ready for the next review</h3><p>Select any result to inspect the envelope.<br />Your filters haven’t changed.</p>{visible.some(f => f.id === lastSelected) && <Button variant="outline" onClick={() => select(lastSelected)}>Reopen last selection</Button>}</section> :
              <section className="lr-preview" aria-label="Envelope quick preview" key={selected}>
                <div className="lr-preview-top"><button className="lr-icon" onClick={close} style={{ display: "flex", alignItems: "center", gap: 7 }}><ArrowLeft />Back to filtered list</button><span>Quick review</span><button className="lr-icon" aria-label="Close quick preview" onClick={close}><X /></button></div>
                <div className="lr-detail-heading"><Status status={item.status} /><h2>{item.subject}</h2><div className="lr-sub">Ref: {item.externalRef} · Created {format(new Date(item.createdAt), "MMM d, yyyy 'at' h:mm a")}</div>
                  <div className="lr-workflow"><Button variant="outline" onClick={() => stub("Send for Further Signature")}><SendHorizonal />Send for Further Signature</Button><Button variant="ghost" size="icon" aria-label="Delete envelope (demo only)" onClick={() => stub("Delete envelope")}><Trash2 /></Button></div>
                </div>
                {!visible.some(f => f.id === selected) && <div className="lr-preview-note" style={{ padding: "0 20px" }}>This selection is outside the current filters. Choose a result or close the preview.</div>}
                <Tabs value={tab} onValueChange={setTab}>
                  <TabsList className="lr-tabs">{tabs.map(t => <TabsTrigger key={t.id} value={t.id}><t.icon style={{ width: 13, height: 13, marginRight: 5 }} />{t.label}{t.id === "communication" && <span style={{ marginLeft: 4 }}>2</span>}</TabsTrigger>)}</TabsList>
                  <TabsContent className="lr-content" value="overview">
                    <div className="lr-filebar">{versionSwitch}{fileLinks}</div>
                    <div className="lr-illustration"><div className="lr-paper-label">Illustrative excerpt · not PDF contents</div><h3>Document approval</h3><p>Reference {item.externalRef}<br />A sample approval document for office review.</p></div>
                    <p className="lr-preview-note">{version === "signed" ? "Signed version selected · demo only" : "Original version selected"} · 3 pages · both versions use the same sample PDF.</p>
                    <Button className="lr-reader-btn" onClick={() => setReader(true)}><Maximize2 />Open dedicated reader<ChevronRight style={{ marginLeft: "auto" }} /></Button>
                    <div className="lr-info"><InfoRow label="Total pages" value={String(item.totalPages)} /><InfoRow label="Last updated" value={format(new Date(item.updatedAt), "MMM d, yyyy · h:mm a")} /><InfoRow label="Signed" value={item.signedPdfUrl ? "Jan 14, 2026 · 2:30 pm (demo)" : "Not signed"} /></div>
                  </TabsContent>
                  <TabsContent className="lr-content" value="signers"><h3>Signers</h3><div className="lr-info"><InfoRow label="Reviewer" value={item.partner + " (fictional)"} /><InfoRow label="Last viewed" value="Jan 14, 2026 · 2:00 pm" /><InfoRow label="Status" value={item.signedPdfUrl ? "Signed (demo)" : "Awaiting signature (demo)"} /></div><p className="lr-preview-note">No signing links, personal credentials or live recipients are connected.</p></TabsContent>
                  <TabsContent className="lr-content" value="communication"><h3>Communication · 2 demo records</h3><div className="lr-timeline">{item.auditEvents.map(e => <div className="lr-event" key={e.id}>{e.id === 1 ? "Signing invitation" : "Invitation reminder"}<small>{format(new Date(e.timestamp), "MMM d, yyyy · h:mm a")}</small></div>)}</div><Button variant="outline" onClick={() => stub("Resend invitation")}><SendHorizonal />Resend invitation</Button><p className="lr-preview-note">Illustrative records. No email delivery is verified.</p></TabsContent>
                  <TabsContent className="lr-content" value="audit"><h3>Audit Trail</h3><div className="lr-timeline"><div className="lr-event">Envelope created<small>Jan 12, 2026 · 9:00 am</small></div>{item.auditEvents.map(e => <div className="lr-event" key={e.id}>{e.eventType}<small>{format(new Date(e.timestamp), "MMM d, yyyy · h:mm a")}</small></div>)}<div className="lr-event">{item.signedPdfUrl ? "Signed (demo)" : "Document viewed (demo)"}<small>Jan 14, 2026 · 2:30 pm</small></div></div><p className="lr-preview-note">Fictional timeline. Not a verified audit record.</p></TabsContent>
                  <TabsContent className="lr-content" value="certificate"><div className="lr-certificate"><Award /><h3>Certificate of Completion</h3><p>The certificate is separate from the signed document.<br />This prototype does not include an authentic certificate.</p><Button variant="outline" disabled><Download />Download certificate — unavailable</Button></div></TabsContent>
                </Tabs>
              </section>}
          </div>
        </main>
      )}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return <div><span>{label}</span><span>{value}</span></div>;
}
function Status({ status }: { status: string }) {
  return <span className={`lr-pill ${status !== "signed" ? "pending" : ""}`}>{status === "signed" ? <CheckCircle2 /> : <Eye />}{status[0].toUpperCase() + status.slice(1)}</span>;
}
