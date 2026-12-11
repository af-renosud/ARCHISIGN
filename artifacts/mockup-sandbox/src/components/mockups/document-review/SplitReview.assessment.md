# SplitReview — senior design assessment

## Direction
**Layout:** bounded preview-first document / summary split pane. **Mood:** precise, composed, work-focused. The source ArchiSign navy, cool paper palette and Open Sans typography remain deliberate brand constraints, rather than introducing an unrelated visual identity. Quiet borders, a restrained signed-state tint and quick hover feedback keep the focus on investigation, not browser chrome.

## Source grounding
Derived from `Current.tsx`: copied its synthetic envelope, document URL, dates, reference, signed state, communication IDs and signer timestamps; retained source imports, shared Button/Tabs, the document information and chronological event logic. Inspected `client/src/pages/envelope-detail.tsx` for filtered-return handling, signed-envelope continuation/delete actions, envelope tabs and separately downloaded certificate. Neither source file nor the extracted stylesheet was edited.

The baseline's two sequential 500px PDF embeds become one selected document with signed selected by default when available. Reader and envelope information are visible concurrently. Envelope tab changes replace only the summary pane, retaining document version, page and zoom. Focus mode removes the summary pane without losing its selection. Returning to the local filtered-list demonstration and reopening the result preserves tab/version/page/zoom/focus state.

Benchmark ideas are conceptual, based on the supplied documentation, not visual inspection: Dropbox's quick-view/fullscreen distinction informs bounded reading plus focus mode; Adobe's separation of navigation and file actions informs two small reader tool rows; Docusign's envelope history separation informs the persistent tabs outside the reader. This is not an imitation of their interfaces.

## Tradeoffs and assessment
This is strongest for staff reading a document while verifying signer completion and event timestamps. It saves vertical travel and makes signed/original selection unambiguous. The cost is reduced reader width: a fixed 330px summary takes meaningful room from landscape plans. A 650px HTML page is never automatically shrunk into illegibility; narrower panes scroll horizontally. Expand offers full-width reading, and Open PDF hands actual file inspection to the browser. A broad drawing may still require external viewing. This intentionally prioritizes comparison and contextual investigation over a compact metadata-only default.

The bounded viewport means long pages need scrolling; page 1's lower approval record is intentionally not all above the fold. The signed badge communicates the fictional envelope status, not document authenticity.

## Responsive and accessibility
Below 768px, the document precedes the stacked summary. The full-size page remains readable using horizontal scrolling, with focus mode available instead of crushed columns. Tabs scroll horizontally rather than wrapping into confusing columns. Shared Radix tabs retain keyboard navigation; controls have labels, visible focus, disabled page boundaries and a live notice. The scrolling document is keyboard-focusable. Signed/original, certificate and demo distinctions are text, not color alone. No animation beyond short interaction feedback is needed.

## Honest prototype / production boundary
This is isolated UI design: no API calls, backend changes, legal signatures or genuine certificates. The reader is expressly illustrative HTML with three local pages and zoom options, not PDF.js and not extracted PDF content. Both versions intentionally resolve to the same provided sample PDF. Open PDF, Open / Print and Download point to that PDF; Open / Print opens the browser PDF viewer where the user invokes its own Print command. It does not pretend to print the illustrative HTML.

Further-signature and delete actions expose an explicit prototype-only notice, making no mutation. Communication IDs do not imply invented message bodies. Certificate download is disabled with a specific explanation because no certificate exists. Local filtered results are a state demonstration, not production routing. The source signing canvas component is not reused.

Production integration requires approval. It should use the existing API/auth layer, real return URL handling, authorized distinct signed/original files and certificate eligibility logic; replace HTML illustration with a safe read-only PDF renderer with page loading, render-error/retry and accessible document handling. Carry forward real workflow dialogs rather than wiring the prototype notices to mutations. Never connect an illustrative sample to a legal approval flow.
