# ArchiSign document-view design review

## Scope and approval boundary

The proposals below were originally isolated from the live application. The user subsequently approved Compact review, which is now integrated into the admin envelope pane. The signer flow, signing fields, generated PDFs, certificates, notifications and permissions remain untouched. The sandbox alternatives remain available as references.

The source baseline is extracted from the real envelope detail component, not a reconstructed screenshot. All prototype documents and people are fictional. The extraction deliberately omits the authenticated application shell and stubs network operations. See the sandbox's `document-review/EXTRACTION.md` for provenance.

## Research and recommendation

The previous source mounted original and signed PDF iframes, each 500px high. This meant more than 1,000px of competing PDF content, in addition to envelope metadata and browser PDF toolbars.

The architect reviewed the actual source and recommends compact review with deliberate reading mode. Senior design proposals explore these hypotheses:

| Direction | Benefit | Cost |
| --- | --- | --- |
| Compact document card + focused reader | Status, version and document actions remain easy to scan; no large viewer until reading is requested. | One additional action to begin reading. |
| Bounded document/summary split pane | Reading and signer context are visible together. | Wide architectural plans need expansion; narrower layouts cannot support two useful columns. |
| Filtered list + quick preview | Fast investigation across several results without losing list context. | Broader dashboard/navigation changes; needs a list-to-detail transition on mobile. |

Recommend the compact direction as the first implementation. It directly addresses the user's complaint with the smallest change to established workflows.

### Benchmark evidence

These are documented interaction patterns, **not** a claim of hands-on visual inspection of competitor accounts:

- [Dropbox previews](https://help.dropbox.com/view-edit/preview): quick view occupies the right half while retaining the file list on the left; full-screen is a separate mode.
- [Adobe Acrobat workspace](https://helpx.adobe.com/acrobat/learn-new-acrobat.html): separates file actions from document tools and navigation.
- [DocuSign downloads](https://support.docusign.com/s/document-item?bundleId=oeq1643226594604&language=en_US&topicId=ufg1578456341295.html): document actions are available through envelope management rather than requiring simultaneous document previews.

## Required interaction contract for implementation

- Default to the signed PDF when present. Original-only envelopes remain usable. Show an explicit unavailable state if neither file exists.
- Never present original and signed versions as equivalent or rename the signed document as the standalone certificate.
- Keep Read, Open/Print and Download discoverable. Certificate of Completion remains a separately labelled action with its existing eligibility rules.
- Mount only the chosen reader on demand. Switching versions should reset or explicitly restore that version's page/zoom; never leave the old version visible under the new label while loading.
- Preserve `returnTo`, dashboard search/status filters and scroll. Closing the reader returns to the same envelope, not the unfiltered dashboard. Browser Back, refresh and direct links need deliberate tests.
- The reader needs page navigation and zoom suitable for portrait documents and large landscape plans. Tiny previews are navigation aids, never a substitute for readable plans.
- Mobile uses a single column and a dedicated reader, with wrapping toolbars and touch-sized controls.
- The reader has a labelled dialog or dedicated reading landmark. Modal opening moves focus inside, traps focus, supports Escape and restores focus to the opening control. Closing must remain possible during loading/failure.
- Provide a loading indicator, explicit load failure, retry, and a direct authenticated file link as fallback. Preview failures must not remove document actions.

## Technical boundary

Do not reuse `LockedPageView` directly as a general admin reader. It contains signer overlays, caps rendered height, has no selectable text layer or reader zoom, and its document cache/render lifecycle is not a neutral reader abstraction.

The smallest safe first release keeps native browser PDF open/print/download paths and mounts only one embedded reader on demand. Native PDF controls differ by browser; custom page/zoom controls in these proposals are an interaction specification, not proof that every native embed supports them.

If consistent in-app navigation/zoom is required, implement a separate neutral PDF.js reader with selectable text, accessible controls, bounded page rendering, render cancellation and cleanup. Do not silently degrade a canvas-only display into the sole accessible reading option.

Printing should open the actual selected PDF, never print the envelope web page. Verify Safari/iOS Open, Share/Print and download on real devices before claiming support. Do not rely exclusively on iframe printing or an HTML download attribute.

## Verification boundary

The approved implementation uses a lazy, single-page PDF.js compatibility reader with a selectable text layer, real page counts, page/zoom controls, and resource cleanup. It is independent of the signer-specific viewer. Browser tests use actual generated PDF bytes with mocked envelope API data, not live customer documents. They cover filtered return navigation, signed/original switching, downloads, focus restoration, landscape/mobile layouts, missing documents and failed-load recovery. Auth remains in place; signed-in live-account UI and physical iOS printing were not verified.

Prototype checks cover renderability, responsive layout and simulated interactions using demo data. They do not verify authenticated production behavior, real signed PDFs, certificate validity or native iOS printing. Those are implementation acceptance checks after design approval.

### Completed review and checks

- Senior design specialists produced independent CompactReview, SplitReview and ListReview proposals, each derived from the extracted source. Their assessments are stored beside their components as `*.assessment.md` in `artifacts/mockup-sandbox/src/components/mockups/document-review/`.
- The compact review specialist independently recommends the review-first approach, agreeing with the architect. Split review suits sustained reading but requires expansion for wide plans; list review suits repeated investigation but has a larger integration boundary.
- Source baseline and all three proposals rendered successfully in browser screenshots. The recommended direction was inspected at desktop and 390px mobile widths, including the focused mobile reader.
- Browser automation verified compact-reader page navigation, zoom, version changes, Escape/close with focus restoration, preserved local list-return context, loading completion, error retry, original-only and no-document states. All three initial mobile layouts had no page-level horizontal overflow. No runtime exceptions were observed.
- Sandbox TypeScript checking passes; its managed preview workflow is running cleanly.
- The main application TypeScript check reports two errors in untouched source: a Pool/Drizzle type mismatch in `server/db.ts` and an unsupported `isEvalSupported` option in `server/services/PdfService.ts`. No application-source files were changed by this design work; these issues require separate investigation.
- The linked sample PDF is synthetic. Signed and original demo controls deliberately share it; the HTML reader demonstrates interaction and is not a PDF rendering engine. Certificate download is explicitly unavailable rather than represented as authentic evidence.
