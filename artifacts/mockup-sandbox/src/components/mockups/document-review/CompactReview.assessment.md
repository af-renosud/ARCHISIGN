# CompactReview — senior-design assessment

## Recommendation
**Layout:** review-first summary with a compact document card and deliberately opened focused reader. **Mood:** calm, efficient and assured; ArchiSign navy, blue-tinted surfaces, restrained warm certificate accent. Existing Open Sans is retained for brand continuity, with Georgia for illustrative document headings. Interaction polish comes from clear selected states, native modal focus handling and persistent local context, not decorative motion.

Recommended over a permanent split view for this task: staff are investigating envelopes, not continuously annotating documents. A split reader steals summary space and makes the document cramped. Recommended over a document-list-led detail page because this fixture contains two versions of one document, not a document collection. One version selector makes the current file unambiguous. The deliberate Read step removes the two 500px native PDF surfaces while retaining direct PDF access.

## Source grounding
Derived from Current.tsx and its shared _group.css, and grounded in client/src/pages/envelope-detail.tsx. The synthetic envelope, title, signed status, reference, dates, three-page count, two communication IDs, audit events and signer timestamps are copied from the extraction. The Document Info / Timeline grouping, five envelope tabs and signed-envelope continuation / deletion actions remain. Filtered-list return reflects the production dashboardReturnUrl behavior, demonstrated locally rather than routed. The fixed Overview extraction becomes functioning local tabs; the two PDF iframes become a compact selected-version card and modal reader.

Documentation ideas, not visual imitation: Dropbox's distinction between quick preview and focused viewing; Adobe's separate navigation and file tools; Docusign's separation of envelope history and actions. No claim of visual benchmark inspection.

## Behavior and tradeoffs
- Signed defaults when present. Signed / Original selection, page, zoom and envelope tab survive reader close and local filtered-list return.
- Read opens a native modal dialog; Escape and Close restore focus to the Read trigger. The initial `?reader=1` query opens the same reader for inspection.
- Real PDF links use the supplied sample file. Open / Print opens it in a browser tab where native print is available; Download uses the same sample PDF and does not show a fake success toast.
- Reader pages are explicitly illustrative HTML, not PDF rendering. Page controls navigate distinct sample text; zoom enlarges text and paper. No tiny fit-page document. At increased zoom, horizontal scrolling is intentional.
- Certificate is separately visible in Overview and as an existing tab. No authentic demo certificate exists; its download is explicitly unavailable.
- Signers and Audit show copied fixture evidence. Communication labels are illustrative deductions from the fixture timeline; unavailable message content is disclosed.
- Workflow actions show explicit non-operational notices rather than pretending to send or delete.
- Preview state control and `?state=loading/error` demonstrate loading and retry. `?document=original` and `?document=none` demonstrate attachment availability while retaining the same synthetic envelope.
- Compact review adds one intentional step before reading. High-frequency document comparison or real annotation would justify a split-reader alternative.

## Responsive and accessibility
Desktop uses two summary columns; mobile becomes one column with Document Info followed by the readable, full-width document action, then Timeline. Five source tabs remain visible at the target phone width and horizontally scrollable on narrower screens rather than being hidden. The reader fills the mobile viewport. At default zoom the HTML text reflows to readable mobile widths; larger zoom scrolls. Zoom starts at 100%, never an unreadable miniature. Controls have names, version buttons expose pressed state, tab semantics use the existing Radix abstraction, focus rings are visible, native dialog provides modal focus containment and Escape handling. Document text is selectable. Disabled certificate and page-end controls disclose limits.

## Production boundary
Isolated UI-only design proposal. No backend, source-app changes, new packages, real navigation, signing, authentication, deletion, certificate issuance, or PDF.js reuse. Production integration requires approval and real version/file availability, secure downloads, certificate service, established envelope workflow dialogs, and actual dashboard filter/selection restoration. Native signing canvas components are intentionally not reused as a document reader.

## Suggested canvas actions (parent-owned)
1. **Inspect focused reader** — “Show CompactReview with ?reader=1 at desktop size; assess version clarity, page controls and PDF fallback links.”
2. **Check mobile review** — “Show CompactReview at 390×844; review the summary-first flow, compact card and full-screen reader.”
3. **Exercise failure & return** — “Show CompactReview with ?reader=1&state=error; retry the illustration, close the reader and demonstrate preserved filtered-list context.”
