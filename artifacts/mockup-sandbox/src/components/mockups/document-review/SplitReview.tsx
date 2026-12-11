import "./_group.css";
import "./SplitReview.css";
import { useRef, useState } from "react";
import { format } from "date-fns";
import {
  ArrowLeft, FileText, CheckCircle2, SendHorizonal, Trash2,
  Users, MessageSquare, Shield, Award, ExternalLink, Download,
  Printer, ChevronLeft, ChevronRight, Maximize2, Minimize2, Layers, Info,
} from "lucide-react";
import { Button } from "./_shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./_shared/ui/tabs";

// Synthetic fixture copied from Current.tsx; the two URLs intentionally share a sample PDF.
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
  signers: [
    { id: 1, lastViewedAt: "2026-01-14T14:00:00", signedAt: "2026-01-14T14:30:00" },
  ],
};
const config = { label: "Signed", icon: CheckCircle2 };
const displayDate = (date: string) => format(new Date(date), "MMM d, yyyy · h:mm a");

export function SplitReview() {
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("overview");
  const [version, setVersion] = useState(envelope.signedPdfUrl ? "signed" : "original");
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [focused, setFocused] = useState(false);
  const [list, setList] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const stub = (action: string) => setNotice(`${action}: prototype only; no live change was made.`);
  const selectedPdf = version === "signed" ? envelope.signedPdfUrl : envelope.originalPdfUrl;
  const goPage = (next: number) => { setPage(next); viewport.current?.scrollTo({ top: 0, left: 0 }); };
  const StatusIcon = config.icon;
  return (
    <div className="document-review-extraction sr">
      <header className="sr-brandbar">
        <div className="sr-brand"><Layers aria-hidden="true" />ArchiSign</div>
        <span className="sr-prototype">UI prototype · fictional DEMO envelope · no live account</span>
      </header>
      <main className="sr-main">
        {list ? (
          <section aria-label="Locally preserved filtered results">
            <div className="sr-return"><button className="sr-back" onClick={() => setList(false)}><ArrowLeft size={15} />Return to selected document</button></div>
            <h1>Filtered documents</h1>
            <p className="sr-side-note">Local demonstration. Your filters and document selection are preserved.</p>
            <div className="sr-listfilters"><span>Search: DEMO-2026-001</span><span>Status: Signed</span><span>Created: January 2026</span></div>
            <button className="sr-result" onClick={() => { setList(false); setNotice("Document reopened with version, page, zoom and envelope tab preserved."); }}>
              <strong>{envelope.subject}</strong>{envelope.externalRef} · Signed · Selected document
              <span style={{ float: "right" }}>Resume review →</span>
            </button>
            <p className="sr-side-note" style={{ marginTop: 16 }}>1 illustrative result · no dashboard routing or data query</p>
          </section>
        ) : (
          <>
            <div className="sr-return">
              <button className="sr-back" onClick={() => setList(true)} data-testid="button-back-detail"><ArrowLeft size={15} />Back to filtered list</button>
              <span className="sr-context">Signed · January 2026 · “DEMO-2026-001”</span>
            </div>
            <div className="sr-heading">
              <div>
                <div className="sr-titleline"><h1>{envelope.subject}</h1><span className="sr-status"><StatusIcon size={12} />{config.label}</span></div>
                <div className="sr-meta"><span>Ref: {envelope.externalRef}</span><span>Created {displayDate(envelope.createdAt)}</span></div>
              </div>
              <div className="sr-actions">
                <Button variant="outline" onClick={() => stub("Send for Further Signature")}><SendHorizonal size={14} className="mr-2" />Send for Further Signature</Button>
                <Button variant="ghost" size="icon" aria-label="Delete envelope (prototype only)" onClick={() => stub("Delete envelope")}><Trash2 size={16} /></Button>
              </div>
            </div>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className="sr-tabs" aria-label="Envelope details">
                <TabsTrigger value="overview"><FileText size={14} />Overview</TabsTrigger>
                <TabsTrigger value="signers"><Users size={14} />Signers</TabsTrigger>
                <TabsTrigger value="communication"><MessageSquare size={14} />Communication<span className="sr-count">{envelope.communicationLogs.length}</span></TabsTrigger>
                <TabsTrigger value="audit"><Shield size={14} />Audit Trail</TabsTrigger>
                <TabsTrigger value="certificate"><Award size={14} />Certificate</TabsTrigger>
              </TabsList>
              <div className={`sr-split ${focused ? "sr-focused" : ""}`}>
                <section className="sr-reader" aria-label="Selected document reader">
                  <div className="sr-filebar">
                    <div className="sr-filechoice"><FileText size={17} />
                      <select aria-label="Document version" value={version} onChange={e => setVersion(e.target.value)}>
                        {envelope.signedPdfUrl && <option value="signed">Signed PDF</option>}
                        <option value="original">Original PDF</option>
                      </select>
                    </div>
                    <div className="sr-tools">
                      <a href={selectedPdf} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />Open PDF</a>
                      <a href={selectedPdf} target="_blank" rel="noopener noreferrer" onClick={() => setNotice("Sample PDF opened. Use the PDF viewer’s Print command; the illustrative HTML is not printed.")}><Printer size={13} />Open / Print</a>
                      <a href={selectedPdf} download={`DEMO-2026-001-${version}-sample.pdf`}><Download size={13} />Download</a>
                    </div>
                  </div>
                  <div className="sr-controls">
                    <div className="sr-controlgroup">
                      <button className="sr-iconbtn" aria-label="Previous illustrative page" disabled={page === 1} onClick={() => goPage(page - 1)}><ChevronLeft size={16} /></button>
                      <span>Page <strong>{page}</strong> of {envelope.totalPages}</span>
                      <button className="sr-iconbtn" aria-label="Next illustrative page" disabled={page === envelope.totalPages} onClick={() => goPage(page + 1)}><ChevronRight size={16} /></button>
                    </div>
                    <div className="sr-controlgroup">
                      <select aria-label="Illustrative document zoom" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
                        <option value={100}>100%</option><option value={125}>125%</option><option value={150}>150%</option>
                      </select>
                      <button className="sr-iconbtn" aria-pressed={focused} onClick={() => setFocused(!focused)}>{focused ? <Minimize2 size={14} /> : <Maximize2 size={14} />}{focused ? "Exit focus" : "Expand"}</button>
                    </div>
                  </div>
                  <div className="sr-viewport" ref={viewport} tabIndex={0} aria-label="Scrollable illustrative document">
                    <article className="sr-paper" style={{ width: 650 * zoom / 100, minHeight: 810 * zoom / 100, padding: `${45 * zoom / 100}px ${48 * zoom / 100}px` }}>
                      <div style={{ zoom: zoom / 100 }}>
                        <div className="sr-paperhead"><strong>ArchiSign</strong><span>ILLUSTRATIVE DOCUMENT<br />{envelope.externalRef} / 0{page}</span></div>
                        <div className="sr-paperlabel">Sample approval record · {version} view</div>
                        {page === 1 ? <>
                          <h2>Document approval</h2>
                          <div className="sr-papermeta"><div><small>Reference</small>{envelope.externalRef}</div><div><small>Issued</small>12 January 2026</div></div>
                          <h3>01 / Scope of review</h3>
                          <p>This illustrative approval record accompanies the sample document. It demonstrates a readable review surface, with envelope details kept alongside the document.</p>
                          <p>The reviewer should verify the document reference, review the submitted information and confirm that the appropriate signing record is present.</p>
                          <h3>02 / Review notes</h3>
                          <p>Drawings, specifications and supporting information are to be read together. Any changes following approval should be submitted for a separate review.</p>
                          <h3>03 / Approval record</h3>
                          <p>{version === "signed" ? "Demo status: signed on 14 January 2026. This is not a legal signature or an authentic signed record." : "Original version selected. This illustrative view does not include a signing record."}</p>
                        </> : page === 2 ? <>
                          <h2>Supporting review notes</h2><p>Illustrative page 2. Confirm references, revisions and the scope of the approval before relying on the document.</p>
                          <h3>Reference checklist</h3><p>Document reference: DEMO-2026-001<br />Review date: 14 January 2026<br />Envelope: Sample document approval</p>
                          <p>This HTML page is not extracted from the sample PDF. Open the PDF to inspect or print the actual sample file.</p>
                        </> : <>
                          <h2>Indicative plan layout</h2><p>Illustrative page 3 — not an architectural drawing. Expand the reader or increase zoom to review details without reducing text size.</p>
                          <div className="sr-plan"><div>Review area A</div><div>Review area B</div><div>Circulation</div><div>Supporting area</div></div>
                          <p>Not to scale. No construction or approval use.</p>
                        </>}
                      </div>
                    </article>
                  </div>
                  <div className="sr-caption"><Info size={12} />Illustrative HTML reader, not the PDF. Signed and original use the same sample file.</div>
                </section>
                {!focused && <TabsContent value={tab} className="sr-side m-0" aria-label={`${tab} envelope details`}>
                  {tab === "overview" ? <>
                    <div className="sr-complete"><CheckCircle2 size={19} /><div><strong>Signing complete · demo</strong><p>1 of 1 signers completed this envelope.</p></div></div>
                    <section className="sr-card"><h2><FileText size={14} />Document Info</h2>
                      <InfoRow label="Reference" value={envelope.externalRef} /><InfoRow label="Total pages" value={String(envelope.totalPages)} />
                      <InfoRow label="Viewing" value={version === "signed" ? "Signed PDF" : "Original PDF"} /><InfoRow label="Status" value={config.label} />
                    </section>
                    <section className="sr-card"><h2>Timeline</h2><div className="sr-timeline">
                      <Event label="Created" date={envelope.createdAt} />
                      {envelope.auditEvents.map(event => <Event key={event.id} label={event.eventType} date={event.timestamp} />)}
                      <Event label="Signed" date={envelope.signers[0].signedAt} />
                    </div></section>
                    <p className="sr-side-note">Signed document first. Switch to the original above; certificate details stay separate.</p>
                  </> : tab === "signers" ? <>
                    <section className="sr-card"><h2><Users size={14} />Signers</h2><span className="sr-status"><CheckCircle2 size={12} />1 of 1 signed</span>
                      <InfoRow label="Signer" value="Demo signer 1" /><InfoRow label="Last viewed" value={displayDate(envelope.signers[0].lastViewedAt)} />
                      <InfoRow label="Signed" value={displayDate(envelope.signers[0].signedAt)} />
                    </section><p className="sr-side-note">The extracted fixture does not include signer identity or credentials. No real signer information is shown.</p>
                  </> : tab === "communication" ? <>
                    <section className="sr-card"><h2><MessageSquare size={14} />Communication · 2 records</h2>
                      {envelope.communicationLogs.map(log => <div className="sr-row" key={log.id}><span>Demo log {log.id}</span><span>Content not supplied</span></div>)}
                    </section><p className="sr-side-note">The source fixture contains IDs only. Message content and replies are unavailable in this prototype.</p>
                  </> : tab === "audit" ? <>
                    <section className="sr-card"><h2><Shield size={14} />Audit Trail</h2><div className="sr-timeline">
                      {envelope.auditEvents.map(event => <Event key={event.id} label={event.eventType} date={event.timestamp} />)}
                    </div><InfoRow label="Last updated" value={displayDate(envelope.updatedAt)} /></section>
                    <p className="sr-side-note">Synthetic events only. This is not an authenticated audit record.</p>
                  </> : <>
                    <section className="sr-card"><h2><Award size={14} />Completion certificate</h2>
                      <p className="sr-side-note">Separate from the signed PDF. No authentic certificate or document hash is supplied by this demo.</p>
                      <Button variant="outline" disabled className="mt-4 w-full"><Download size={14} className="mr-2" />Download certificate</Button>
                    </section><p className="sr-side-note">Certificate download is intentionally unavailable. The sample document is not a certificate.</p>
                  </>}
                </TabsContent>}
              </div>
            </Tabs>
          </>
        )}
        <footer className="sr-footer"><span className="sr-notice" role="status" aria-live="polite">{notice || "Prototype only. No legally signed document or authentic certificate."}</span><span>Split review / DEMO-2026-001</span></footer>
      </main>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return <div className="sr-row"><span>{label}</span><span>{value}</span></div>;
}
function Event({ label, date }: { label: string; date: string }) {
  return <div className="sr-event">{label}<time dateTime={date}>{displayDate(date)}</time></div>;
}
