# ListReview — investigate without leaving the search

## Senior-design assessment
**Layout:** master–detail investigation workspace, with a separate reading mode.
**Mood:** compact architectural office / quiet confidence. The existing ArchiSign navy and warm sandstone accents remain; Open Sans is deliberately retained from the extracted brand, with Georgia used only inside the illustrative document. Soft slate surfaces distinguish results, tools and paper. Motion is a short opacity/translation arrival, disabled for reduced motion.

The distinguishing behavior is persistent search beside a quick envelope review, not another full-page PDF. Search and selection are independent: filtering can leave the selected envelope visible, with an explicit out-of-results note. Closing returns focus to the selected result when it still exists. The dedicated reader preserves selection, version, tab and filters when returning.

## Source grounding
- Derived from `Current.tsx`: copied its exact primary fixture, timestamps, references, audit events and sample-file URLs; retained subject/status/reference, further-signature and delete actions, all five envelope tabs, and the `InfoRow` concept. Imports `./_group.css` without modifying it.
- `client/src/pages/envelope-detail.tsx`: retained filtered-list return language, separation of envelope workflow from file tools, and separately labelled Certificate of Completion.
- `client/src/pages/dashboard.tsx`: retained project/reference, partner and general search concepts plus status filtering and status presets. Secondary list entries are clearly fictional synthetic companion fixtures, not real project data. The primary envelope is unchanged across directions.
- Benchmark documentation supplied in the brief informed quick-view versus reading separation (Dropbox), file versus navigation tool hierarchy (Adobe), and envelope action/history separation (Docusign). No visual inspections or imitation are claimed.

## Prototype behavior / honesty
Defaults to signed when available; an unsigned fixture selects original. The compact panel contains a labelled illustrative excerpt, not a shrunken PDF. Reader pages and text zoom are local HTML illustrations, not PDF rendering. Open / print opens the real sample PDF in the browser, where its print command is available; Download points to that same sample PDF. Signed and original both resolve to the same demonstration file, disclosed beside the excerpt.
Workflow buttons produce explicit local notices, with no backend mutation, email or legal claim. Certificate download is disabled because there is no authentic certificate. No credentials or actual signing endpoints are used. Empty filtered results and out-of-filter selections have composed states.

## Tradeoffs
The strongest direction for staff investigating multiple records. It prevents repeated searching and makes switching envelopes cheap. Quick review deliberately omits a full document canvas: users take one extra step for reading. At 1280 pixels, list rows stay legible and metadata is compact but comfortably scannable. A dedicated reader supports actual reading sizes (100–150%), with horizontal overflow on narrow screens rather than reducing text to an unreadable thumbnail.

The status selector is single-select in this isolated hypothesis; production would need the dashboard's existing multi-status popover, presets and persisted selection semantics. This is not permission to regress them. The prototype does not represent a complete replacement dashboard (new-envelope creation, queries and full data management are out of scope).

## Responsive / accessibility
Below 768px, selecting a list entry replaces the list with detail. An explicit Back to filtered list restores the same local filters; no squeezed columns. Reader return is separately labelled Back to document & results. Inputs have visible labels; rows are keyboard-operable buttons; tab behavior comes from the extracted Radix tabs; selected states use `aria-pressed`. Icon-only actions have accessible names and focus outlines. Reader overflow is keyboard-focusable. Production should validate focus restoration on mobile, announce result counts, restore list scroll and test screen-reader reading order.

## Production boundary — approval required
No main app files, backend, packages or shared styles changed. All data lives in component state. Integration is broader than a document-pane swap: the dashboard would own selected envelope, query-string snapshots, status persistence, list scroll and return context; the detail pane would require safe reuse of existing queries, permissions, workflow dialogs and certificate retrieval. Browser Back/deep links and race-safe record switching need explicit tests. Preserve existing source mutations, signer security, full communication tools and audit data rather than shipping these stubs. Use an approved read-only document renderer, not the signing-specific canvas component. Production integration requires approval.

## Verification
Sandbox `npm run typecheck` passed. The actual preview at `/__mockup/preview/document-review/ListReview`, port 23636, was screenshot-checked at 1280 × 800: content renders, styles and icons load, no error overlay or browser runtime errors. Screenshot checks initial state only; interacted reader, workflow notices and return-focus behavior are implemented but not claimed as browser-tested.
