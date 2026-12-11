import { lazy, Suspense, useState } from "react";
import { Award, BookOpen, ChevronRight, Download, ExternalLink, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import "./document-review.css";

const PdfReader = lazy(() => import("./pdf-reader"));

type Props = {
  envelopeId: number;
  subject: string;
  reference: string | null;
  totalPages: number;
  originalUrl: string | null;
  signedUrl: string | null;
  onCertificate: () => void;
};

/** Administrative document access only; never changes the signing document. */
export function DocumentReview({ envelopeId, subject, reference, totalPages, originalUrl, signedUrl, onCertificate }: Props) {
  const [chosen, setChosen] = useState<"signed" | "original" | null>(null);
  const version = chosen === "original" && originalUrl ? "original" : signedUrl ? "signed" : "original";
  const url = version === "signed" ? signedUrl : originalUrl;
  const label = version === "signed" ? "Signed" : "Original";
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState("fit");
  const [downloading, setDownloading] = useState(false);
  const { toast } = useToast();

  async function download() {
    if (!url || downloading) return;
    setDownloading(true);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Download failed");
      const blob = await response.blob();
      if (!blob.type.toLowerCase().includes("pdf") && !(await blob.slice(0, 5).text()).startsWith("%PDF-")) {
        throw new Error("Not a PDF");
      }
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `envelope-${envelopeId}-${version}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch {
      toast({ title: "Could not download document", description: "Please try again, or use Open / Print PDF.", variant: "destructive" });
    } finally {
      setDownloading(false);
    }
  }

  const versions = () => (
    <div className="dr-versions" role="group" aria-label="Document version">
      {(["signed", "original"] as const).filter(v => v === "signed" ? signedUrl : originalUrl).map(v => (
        <button key={v} type="button" aria-pressed={version === v} onClick={() => {
          if (version !== v) { setChosen(v); setPage(1); }
        }}>{v === "signed" ? "Signed" : "Original"}</button>
      ))}
    </div>
  );
  const actions = () => url && (
    <div className="dr-links">
      <a href={url} target="_blank" rel="noopener noreferrer" data-testid={`button-view-${version}-pdf`} aria-label={`Open / Print ${label.toLowerCase()} PDF (new tab)`}>
        <ExternalLink aria-hidden="true" />Open / Print PDF
      </a>
      <button type="button" onClick={download} disabled={downloading} aria-label={`Download ${label.toLowerCase()} PDF`}>
        <Download aria-hidden="true" />{downloading ? "Downloading…" : "Download PDF"}
      </button>
    </div>
  );

  return <div className="document-review">
    <Dialog open={open} onOpenChange={setOpen}>
      <section className="dr-card" aria-label="Document" data-testid="document-review-card">
        <div className="dr-file-icon"><FileText aria-hidden="true" /></div>
        <div className="dr-body">
          <h3>{url ? `${label} document` : "No document available"}</h3>
          <p>{url ? `${totalPages} document ${totalPages === 1 ? "page" : "pages"} · ${version === "signed" ? "Signed version" : "Before signing"}` : "No PDF is attached to this envelope."}</p>
          {url && versions()}
          {url && <p>{version === "signed" ? "The signed PDF may also include completion certificate pages." : "The original document, before signatures were applied."}</p>}
        </div>
        {url && <div className="dr-actions">
          <DialogTrigger asChild><Button className="dr-read" data-testid="button-read-document"><BookOpen className="h-4 w-4 mr-2" />Read {label.toLowerCase()} document</Button></DialogTrigger>
          {actions()}
        </div>}
      </section>
      {url && <DialogContent className="document-reader" data-testid="document-reader">
        <header className="dr-reader-heading">
          <DialogTitle>{label} document · {reference || `Envelope #${envelopeId}`}</DialogTitle>
          <DialogDescription>{subject}</DialogDescription>
        </header>
        <Suspense fallback={<div role="status" className="dr-message">Loading document reader…</div>}>
          <PdfReader key={url} url={url} page={page} onPage={setPage} zoom={zoom} onZoom={setZoom} versions={versions()} actions={actions()} />
        </Suspense>
      </DialogContent>}
    </Dialog>
    <div className="dr-certificate">
      <div><Award aria-hidden="true" /><span>Signing certificate<small>Separate from the document</small></span></div>
      <button type="button" onClick={onCertificate}>View certificate details<ChevronRight aria-hidden="true" /></button>
    </div>
  </div>;
}
