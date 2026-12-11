import { useEffect, useRef, useState, useCallback } from "react";
import { FileText, PenTool, CheckCircle2 } from "lucide-react";
import { FittedSignatureText } from "@/components/fitted-signature-text";

interface PlacedField {
  id: number;
  type: "initial" | "signature" | "date" | "text";
  pageNumber: number;
  xPos: number;
  yPos: number;
  width: number | null;
  height: number | null;
  value?: string | null;
}

interface LockedPageViewProps {
  pdfUrl: string;
  pageNumber: number;
  fields: PlacedField[];
  signerFullName: string;
  initialPlaced: boolean;
  signaturePlaced: boolean;
  showFixedBottomSignaturePlaceholder: boolean;
  onClickInitial?: () => void;
  onClickSignature?: () => void;
  initialPending?: boolean;
  signaturePending?: boolean;
  onReadyChange?: (ready: boolean) => void;
}

let pdfjsLibPromise: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import("pdfjs-dist/legacy/build/pdf.mjs").then(async (lib) => {
      const workerUrl = (await import("pdfjs-dist/legacy/build/pdf.worker.mjs?url")).default;
      lib.GlobalWorkerOptions.workerSrc = workerUrl;
      return lib;
    });
  }
  return pdfjsLibPromise;
}

const docCache = new Map<string, Promise<any>>();
function loadDocument(pdfUrl: string) {
  if (!docCache.has(pdfUrl)) {
    const promise = loadPdfjs().then((lib) =>
      lib.getDocument({ url: pdfUrl, withCredentials: false }).promise,
    );
    docCache.set(pdfUrl, promise);
  }
  return docCache.get(pdfUrl)!;
}

const signerInitialsOf = (fullName: string) =>
  fullName.split(" ").map(n => n[0]).join("").toUpperCase();

export function LockedPageView({
  pdfUrl,
  pageNumber,
  fields,
  signerFullName,
  initialPlaced,
  signaturePlaced,
  showFixedBottomSignaturePlaceholder,
  onClickInitial,
  onClickSignature,
  initialPending,
  signaturePending,
  onReadyChange,
}: LockedPageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(true);
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number; pageWidthPt: number; pageHeightPt: number } | null>(null);
  const onReadyChangeRef = useRef(onReadyChange);
  onReadyChangeRef.current = onReadyChange;

  useEffect(() => {
    onReadyChangeRef.current?.(!isRendering && !renderError && !!renderedSize);
  }, [isRendering, renderError, renderedSize]);

  const renderPage = useCallback(async () => {
    setRenderError(null);
    setIsRendering(true);
    try {
      const doc = await loadDocument(pdfUrl);
      if (pageNumber < 1 || pageNumber > doc.numPages) {
        throw new Error(`Page ${pageNumber} out of range`);
      }
      const page = await doc.getPage(pageNumber);

      const containerWidth = containerRef.current?.clientWidth ?? 800;
      const maxHeight = Math.min(window.innerHeight * 0.78, 1100);

      const baseViewport = page.getViewport({ scale: 1 });
      const scaleByWidth = containerWidth / baseViewport.width;
      const scaleByHeight = maxHeight / baseViewport.height;
      const cssScale = Math.min(scaleByWidth, scaleByHeight);
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
      const viewport = page.getViewport({ scale: cssScale * dpr });

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
      canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

      await page.render({ canvasContext: ctx, viewport, canvas }).promise;

      setRenderedSize({
        w: Math.floor(viewport.width / dpr),
        h: Math.floor(viewport.height / dpr),
        pageWidthPt: baseViewport.width,
        pageHeightPt: baseViewport.height,
      });
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRendering(false);
    }
  }, [pdfUrl, pageNumber]);

  useEffect(() => {
    void renderPage(); // errors are caught inside and shown via renderError
  }, [renderPage]);

  useEffect(() => {
    const onResize = () => renderPage();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [renderPage]);

  const initialFields = fields.filter(f => f.type === "initial");
  const signatureFields = fields.filter(f => f.type === "signature");
  const fixedTextFields = fields.filter(f => f.type === "text" && f.value);
  const initials = signerInitialsOf(signerFullName);

  return (
    <div
      ref={containerRef}
      className="w-full flex flex-col items-center bg-muted rounded-md overflow-hidden"
      data-testid={`locked-page-view-${pageNumber}`}
    >
      <div
        className="relative inline-block min-h-40 bg-white shadow-md"
        style={renderedSize ? { width: renderedSize.w, height: renderedSize.h } : undefined}
      >
        <canvas
          ref={canvasRef}
          className="block"
          data-testid={`locked-page-canvas-${pageNumber}`}
        />

        {isRendering && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/70 backdrop-blur-sm">
            <div role="status" className="w-48 space-y-3 p-4">
              <div className="h-3 rounded bg-muted motion-safe:animate-pulse" />
              <div className="h-3 w-3/4 rounded bg-muted motion-safe:animate-pulse" />
              <span className="sr-only">Loading page {pageNumber}</span>
            </div>
          </div>
        )}

        {renderError && (
          <div className="absolute inset-0 flex items-center justify-center bg-white p-6">
            <div className="text-center space-y-2" role="alert">
              <FileText className="h-12 w-12 text-muted-foreground/40 mx-auto" />
              <p className="text-sm text-destructive">Could not render page {pageNumber}</p>
              <p className="text-xs text-muted-foreground">{renderError}</p>
              <button type="button" onClick={() => { docCache.delete(pdfUrl); void renderPage(); }} className="rounded border px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                Retry loading page
              </button>
            </div>
          </div>
        )}

        {renderedSize && !isRendering && !renderError && initialFields.map((initialField, index) => (
          <FieldOverlay
            key={initialField.id}
            field={initialField}
            renderedSize={renderedSize}
            placed={initialPlaced}
            kind="initial"
            label={`Initial [${initials}]`}
            placedValue={initials}
            onClick={onClickInitial}
            pending={!!initialPending}
            testId={index === 0 ? `field-initial-page-${pageNumber}` : `field-initial-${initialField.id}`}
            signerFullName={signerFullName}
          />
        ))}

        {renderedSize && !isRendering && !renderError && signatureFields.map((signatureField, index) => (
          <FieldOverlay
            key={signatureField.id}
            field={signatureField}
            renderedSize={renderedSize}
            placed={signaturePlaced}
            kind="signature"
            label="Sign here"
            placedValue={signerFullName}
            onClick={onClickSignature}
            pending={!!signaturePending}
            testId={index === 0 ? `field-signature-page-${pageNumber}` : `field-signature-${signatureField.id}`}
            signerFullName={signerFullName}
          />
        ))}

        {renderedSize && fixedTextFields.map((field) => (
          <ReadOnlyTextOverlay
            key={field.id}
            field={field}
            renderedSize={renderedSize}
          />
        ))}

        {renderedSize && !isRendering && !renderError && showFixedBottomSignaturePlaceholder && (
          <FixedBottomSignatureOverlay
            renderedSize={renderedSize}
            placed={signaturePlaced}
            signerFullName={signerFullName}
            onClick={onClickSignature}
            pending={!!signaturePending}
          />
        )}
      </div>
    </div>
  );
}

function ReadOnlyTextOverlay({
  field,
  renderedSize,
}: {
  field: PlacedField;
  renderedSize: { w: number; h: number };
}) {
  const left = field.xPos * renderedSize.w;
  const top = field.yPos * renderedSize.h;
  const width = (field.width ?? 0.3) * renderedSize.w;
  const height = (field.height ?? 0.04) * renderedSize.h;
  const text = field.value ?? "";
  const fittedSize = Math.max(
    0.5,
    Math.min(12, height * 0.7, (width - 8) / Math.max(1, text.length * 0.55)),
  );

  return (
    <div
      className="absolute pointer-events-none flex items-center overflow-hidden px-1 whitespace-nowrap text-slate-800"
      style={{ left, top, width, height, fontSize: fittedSize }}
      data-testid={`field-fixed-text-${field.id}`}
      title={text}
    >
      {text}
    </div>
  );
}

function FieldOverlay({
  field,
  renderedSize,
  placed,
  kind,
  label,
  placedValue,
  onClick,
  pending,
  testId,
  signerFullName,
}: {
  field: PlacedField;
  renderedSize: { w: number; h: number };
  placed: boolean;
  kind: "initial" | "signature";
  label: string;
  placedValue: string;
  onClick?: () => void;
  pending: boolean;
  testId: string;
  signerFullName: string;
}) {
  const left = field.xPos * renderedSize.w;
  const top = field.yPos * renderedSize.h;
  const width = (field.width ?? (kind === "signature" ? 0.25 : 0.08)) * renderedSize.w;
  const height = (field.height ?? (kind === "signature" ? 0.06 : 0.04)) * renderedSize.h;

  if (placed) {
    return (
      <div
        className={`absolute pointer-events-none flex items-center justify-center border rounded-sm ${
          kind === "signature"
            ? ""
            : "bg-blue-50/70 dark:bg-blue-950/40 border-blue-300 dark:border-blue-800"
        }`}
        style={{
          left,
          top,
          width,
          height,
          ...(kind === "signature"
            ? { borderColor: "#0F2C59", backgroundColor: "rgba(15, 44, 89, 0.06)" }
            : {}),
        }}
        data-testid={`${testId}-placed`}
      >
        {kind === "signature" ? (
          <FittedSignatureText
            text={signerFullName}
            className="px-1 text-center"
            maxFontSize={Math.min(18, Math.max(1, height * 0.45))}
          />
        ) : (
          <span className="font-semibold text-blue-800 dark:text-blue-200 flex items-center gap-1 px-1">
            <CheckCircle2 className="h-3 w-3" />
            <span className="text-xs">{placedValue}</span>
          </span>
        )}
      </div>
    );
  }

  if (!onClick) {
    return (
      <div
        className="absolute flex items-center justify-center border-2 border-solid border-[#F97316] bg-background/90 rounded-sm text-[#0F2C59]"
        style={{ left, top, width, height }}
        data-testid={`${testId}-preview`}
        title={kind === "signature" ? "Signature location — applied only after your final consent" : "Initials location"}
      >
        <span className="truncate px-1" style={{ fontSize: Math.max(6, Math.min(12, height * 0.4)) }}>
          {kind === "signature" ? "Signature location" : "Initials location"}
        </span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      className="absolute flex items-center justify-center border-2 border-solid border-[#F97316] bg-orange-50/80 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-900/60 text-orange-700 dark:text-orange-300 rounded-sm shadow-sm cursor-pointer disabled:cursor-wait focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary motion-safe:animate-pulse"
      style={{ left, top, width, height }}
      data-testid={`${testId}-placeholder`}
    >
      <PenTool className="h-3.5 w-3.5 mr-1" />
      <span className="text-xs font-semibold uppercase tracking-wide truncate px-1">
        {pending ? "Saving…" : label}
      </span>
    </button>
  );
}

function FixedBottomSignatureOverlay({
  renderedSize,
  placed,
  signerFullName,
  onClick,
  pending,
}: {
  renderedSize: { w: number; h: number; pageWidthPt: number; pageHeightPt: number };
  placed: boolean;
  signerFullName: string;
  onClick?: () => void;
  pending: boolean;
}) {
  // Mirror PdfService.stampSignedPdf() fixed_bottom_centre geometry exactly:
  //   boxWidth = 260pt (fallback when annotation.width is unset)
  //   boxHeight = signatureLineHeight(22) + padding(8) + metaLineHeight(12)*4 + padding(8) = 86pt
  //   boxX     = (pageWidth - boxWidth) / 2
  //   boxY     = 10mm padding from page bottom (≈ 28.35pt)
  // We project these PDF-point values into rendered CSS pixels via pageWidthPt/pageHeightPt.
  const BOX_WIDTH_PT = 260;
  const BOX_HEIGHT_PT = 86;
  const BOTTOM_PADDING_PT = 28.35;
  const pxPerPtX = renderedSize.w / renderedSize.pageWidthPt;
  const pxPerPtY = renderedSize.h / renderedSize.pageHeightPt;
  const width = BOX_WIDTH_PT * pxPerPtX;
  const height = BOX_HEIGHT_PT * pxPerPtY;
  const left = (renderedSize.pageWidthPt - BOX_WIDTH_PT) / 2 * pxPerPtX;
  const top = renderedSize.h - height - BOTTOM_PADDING_PT * pxPerPtY;

  if (placed) {
    return (
      <div
        className="absolute pointer-events-none flex items-center justify-center border rounded-sm"
        style={{
          left,
          top,
          width,
          height,
          borderColor: "#0F2C59",
          backgroundColor: "rgba(15, 44, 89, 0.06)",
        }}
        data-testid="field-signature-fixed-bottom-placed"
      >
        <FittedSignatureText
          text={signerFullName}
          className="px-1 text-center"
          maxFontSize={Math.min(18, Math.max(1, height * 0.38))}
        />
      </div>
    );
  }

  if (!onClick) {
    return (
      <div
        className="absolute flex items-center justify-center border-2 border-solid border-[#F97316] bg-background/90 text-[#0F2C59] rounded-sm"
        style={{ left, top, width, height }}
        data-testid="field-signature-fixed-bottom-preview"
      >
        <span className="text-xs text-center px-1">Signature location<br />Applied after your consent</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      className="absolute flex flex-col items-center justify-center border-2 border-solid border-[#F97316] bg-orange-50/80 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-900/60 text-orange-700 dark:text-orange-300 rounded-sm shadow-sm cursor-pointer disabled:cursor-wait focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary motion-safe:animate-pulse"
      style={{ left, top, width, height }}
      data-testid="field-signature-fixed-bottom-placeholder"
    >
      <span className="text-[10px] font-bold uppercase tracking-wide">
        {pending ? "Signing…" : "Sign here"}
      </span>
      <FittedSignatureText
        text={signerFullName}
        className="max-w-full px-1 text-center"
        maxFontSize={Math.min(18, Math.max(1, height * 0.32))}
      />
    </button>
  );
}
