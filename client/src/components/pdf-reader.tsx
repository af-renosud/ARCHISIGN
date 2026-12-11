import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
// Use the compatibility build in both contexts (including older Safari/Chromium).
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

function readerFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (name === "PasswordException") return "This PDF requires a password. Use Open / Print PDF to open it in your browser.";
  if (name === "InvalidPDFException") return "The downloaded file could not be read as a PDF. Use Open / Print PDF to check the document.";
  if (/worker|dynamically imported module|module script/i.test(message)) return "The PDF reader could not start. Refresh this page to load the latest reader, or use Open / Print PDF.";
  return "The PDF reader could not process this document. Use Open / Print PDF, or retry the preview.";
}

type Props = {
  url: string;
  page: number;
  onPage: (page: number) => void;
  zoom: string;
  onZoom: (zoom: string) => void;
  versions: ReactNode;
  actions: ReactNode;
};

/** A single-page, lazy reader. Resources are released on close or version change. */
export default function PdfReader({ url, page, onPage, zoom, onZoom, versions, actions }: Props) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [width, setWidth] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0, scale: 1 });
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    let task: ReturnType<typeof getDocument> | undefined;
    setDocument(null);
    setError(null);
    setRendering(true);
    // Fetch complete bytes with the same session as the admin page. Avoid
    // relying on PDF.js streaming/range requests through the storage proxy.
    const timeout = window.setTimeout(() => {
      if (disposed) return;
      disposed = true;
      controller.abort();
      void task?.destroy().catch(() => {});
      setError("The document took too long to load. Retry preview or use Open / Print PDF.");
      setRendering(false);
    }, 60_000);
    async function load() {
      let phase: "download" | "reader" = "download";
      try {
        const response = await fetch(url, { credentials: "same-origin", signal: controller.signal });
        if (!response.ok) {
          const detail = response.status === 401 || response.status === 403
            ? "Your session has expired or access was denied. Sign in again, then reopen this envelope."
            : response.status === 404
              ? "The PDF file could not be found. The envelope record is still available."
              : `The document server returned HTTP ${response.status}. Retry preview or use Open / Print PDF.`;
          if (!disposed) { setError(detail); setRendering(false); }
          return;
        }
        const data = new Uint8Array(await response.arrayBuffer());
        if (disposed) return;
        if (!new TextDecoder().decode(data.subarray(0, 1024)).includes("%PDF-")) {
          setError("The server returned something other than a PDF. Sign in again if prompted, then retry.");
          setRendering(false);
          return;
        }
        phase = "reader";
        task = getDocument({ data });
        const pdf = await task.promise;
        if (!disposed) setDocument(pdf);
      } catch (failure) {
        if (!disposed) {
          setError(phase === "download"
            ? "The PDF download was interrupted. Check your connection and retry, or use Open / Print PDF."
            : readerFailure(failure));
          setRendering(false);
        }
      } finally {
        window.clearTimeout(timeout);
      }
    }
    void load();
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      controller.abort();
      void task?.destroy().catch(() => {});
    };
  }, [url, attempt]);

  useEffect(() => {
    const element = area.current!;
    const observer = new ResizeObserver(() => setWidth(Math.max(1, element.clientWidth - 32)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!document || !width) return;
    let disposed = false;
    let render: RenderTask | undefined;
    let layer: TextLayer | undefined;
    setRendering(true);
    setError(null);
    text.current?.replaceChildren();
    area.current?.scrollTo({ top: 0, left: 0 });
    const actualPage = Math.min(Math.max(1, page), document.numPages);
    if (actualPage !== page) onPage(actualPage);
    async function draw() {
      try {
        const pdfPage = await document!.getPage(actualPage);
        if (disposed) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const scale = zoom === "fit" ? Math.min(width, 1100) / base.width : Number(zoom) / 100;
        const viewport = pdfPage.getViewport({ scale });
        setSize({ width: viewport.width, height: viewport.height, scale });
        const target = canvas.current!;
        // Limit raster allocation for large architectural drawings on mobile.
        const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
        target.width = Math.ceil(viewport.width * ratio);
        target.height = Math.ceil(viewport.height * ratio);
        render = pdfPage.render({ canvas: target, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
        await render.promise;
        if (disposed) return;
        layer = new TextLayer({ textContentSource: pdfPage.streamTextContent(), container: text.current!, viewport });
        await layer.render();
        if (!disposed) setRendering(false);
      } catch {
        if (!disposed) { setError("This page could not be displayed. Try another page, retry the preview, or use Open / Print PDF."); setRendering(false); }
      }
    }
    void draw();
    return () => { disposed = true; render?.cancel(); layer?.cancel(); };
  }, [document, page, zoom, width, onPage]);

  return <>
    <div className="dr-toolbar">
      {versions}
      <div className="dr-page-controls">
        <Button variant="outline" size="icon" aria-label="Previous page" disabled={!document || page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
        <span aria-live="polite">Page {page} of {document?.numPages ?? "…"}</span>
        <Button variant="outline" size="icon" aria-label="Next page" disabled={!document || page >= document.numPages} onClick={() => onPage(page + 1)}><ChevronRight className="h-4 w-4" /></Button>
        <select aria-label="Reader zoom" value={zoom} onChange={event => onZoom(event.target.value)}>
          <option value="fit">Fit width</option>
          <option value="100">100%</option><option value="125">125%</option><option value="150">150%</option><option value="200">200%</option>
        </select>
      </div>
      {actions}
    </div>
    <div ref={area} className="dr-paper-area" tabIndex={0} aria-label="Document pages">
      {error ? <div className="dr-message" role="alert">
        <h3>Document preview unavailable</h3>
        <p>{error}</p>
        <p>Your envelope and signed document are unchanged.</p>
        <Button variant="outline" onClick={() => setAttempt(value => value + 1)}>Retry preview</Button>
      </div> : rendering && <div className="dr-loading" role="status">Loading document page…</div>}
      <div className="dr-paper" style={{ width: size.width, height: size.height, visibility: rendering || error ? "hidden" : "visible", "--total-scale-factor": size.scale } as React.CSSProperties} aria-busy={rendering}>
        <canvas ref={canvas} style={{ width: size.width, height: size.height }} aria-label={`PDF page ${page}`} role="img" />
        <div ref={text} className="dr-text-layer" />
      </div>
    </div>
    <footer className="dr-reader-footer">Use Open / Print PDF for the browser’s printing controls.</footer>
  </>;
}
