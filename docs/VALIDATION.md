# Validation summary

## Cover search, review keys and iPhone barcode reader (2026-12-16)

On 2026-12-16, the cover stack (keyboard review and bulk approve, ISBN/ASIN search and picture links, barcode scan with the iPhone reader) on top of `main` with the library imports passed TypeScript checks, **382 unit tests** across **36 files**, and the root and `/vaayana/` production builds. Run sequentially in Chromium through Playwright, the root suite passed **91 checks** with **2 opt-in live skips** and **0 failures**, and the same 91 checks passed against the `/vaayana/` build. The Pages deployment checks passed **3**, with the opt-in live provider lookup skipped.

The barcode check removes BarcodeDetector, as on Safari on iPhone, and shows a fake camera a drawn EAN-13 barcode of an invented ISBN. Vaayana's WebAssembly reader was not requested before **Scan barcode** was tapped, then loaded only from the build's own `assets/` path (no CDN request), decoded the ISBN, and searched covers with no CSP errors. Neither the reader chunk nor its WASM is in the service-worker precache. This is Chromium standing in for Safari; a real iPhone camera was not tested.

## Current check (2026-12-15)

On 2026-12-15, `main` (after the Google Books cover options and the book dialog's **Find cover**) passed TypeScript checks, **301 unit tests** across **28 files**, and the root production build. The root end-to-end suite ran sequentially in Chrome Headless Shell 158 through Playwright: **74 checks**, **72 passed**, **2 intentional opt-in live provider/model skips**, **0 failures**. That includes **22 cover-review checks** and **17 cover/photo checks**.

The new cover-review check saves an invented Google Books key in Settings and serves fixture responses for both the Google Books search and its picture host. The search carries only the title, author, and key, with the site address as the only referrer. Google options appear next to Open Library ones, change nothing until the reader approves one, and the approved volume ID is in an exported backup while the key is not. Unit checks cover Google response parsing, rejecting invalid keys and volumes, Google options coming after Open Library ones in automatic and manual lookups, no Google request when Open Library already found a cover, and keeping Open Library options when Google fails. No check calls the real Google Books service.

Not repeated in this pass: the **47 scoped Pages checks** under `/vaayana/`, the 1440-pixel/390-pixel visual inspection, the automated accessibility scan, and the opt-in live Open Library and model checks. The results below are from those earlier runs.

The dependency audit on the same day, after the `minimatch` and `terser` updates merged, reported **5 findings: 2 high and 3 moderate**, none critical, all in install-time, build, or test tooling (`tar`, `ws`, `glob`, `workbox-build`, `vite-plugin-pwa`). See the README's **Verification limits** for details.

## Cover review release (2026-11-30)

On 2026-11-30, the visual cover-review source passed **281 unit tests** across **26 files**, TypeScript checks, and both root and GitHub Pages production builds. Final local browser gates used Chrome 158 through Playwright, fresh isolated profiles, and immutable production artifacts whose served bundle hashes were checked. Run sequentially, the root suite passed **69 checks**, with **2 intentional opt-in live provider/model skips** and **0 failures**; all **47 scoped Pages checks** passed. These are local preview results, not a claim that the final published HTTPS site has passed.

Both builds passed all **19 new cover-review checks**, including an existing no-candidate job gaining fresh options without re-import/reset, no searches from merely opening the page, approval changing only its selected cover, offline approval with existing consent, durable Skip and explicit reopening, six-book pagination, six-to-twelve option expansion, serial rate-limited manual queries, and bounded hostile provider input. Cross-tab edits, photo uploads, deletion, permission revocation, and cancellation prevented stale choices from being applied. Thumbnail checks covered lazy loading, aborting offline, mounting while already offline without a request, reconnecting with consent, and remaining blocked after preview revocation. No AI model was requested.

A separate visual check passed at **1440-pixel desktop** and **390-pixel mobile** viewport widths. Four screenshots with fully decoded, distinct generated cover pictures were inspected. The desktop's five-column option grid and mobile's two-column grid kept saved-book identity, evidence, publication information, source links, and Approve controls readable without horizontal overflow or overlap. Keyboard focus, Skip/Approve controls, six-book grouping, and expansion from six to twelve options were checked. This is browser viewport evidence, not testing on a physical phone.

The **17 existing cover/photo checks** also passed on both builds, including explicit opt-in, conservative matching, retained legacy image consent, cancellation/resume, cross-tab coordination, storage-failure halt/retry, and local-photo priority over late provider results. Actual browser Canvas preparation accepted JPEG, PNG, and WebP, removed browser-added ICC metadata before strict storage validation, and kept valid photos through replacement, invalid-input rejection, offline display, full-backup transfer to a fresh profile, removal, and re-upload. Fixtures used invented books and generated pixels; no personal catalog or photographs were queried or uploaded.

Unit checks also covered the 325-invented-book scheduler with fake time, short and longer-than-five-minute offline recovery, opt-out/cancellation while waiting, meaningful title-symbol distinctions, atomic cover revision guards, malformed JPEG/metadata rejection, the full 8 MiB photo budget, and portable-backup limits. A real shared-client regression checked cached automatic no-match → fresh manual options → Skip → explicit refresh from an older entry → approval, while preserving the diary and rating. Explicit refresh reused the same URL and normal request guards; automatic caching remained enabled. The default client's measured request gaps stayed above one second. The fake-clock queue test is not a measurement of 325 real provider requests.

Six settled earlier-baseline screens had no detected WCAG 2 A/AA or 2.1 AA violations in the automated accessibility scan. These are scoped checks, not a complete accessibility or device certification.

Browser checks covered catalog/edition entry, protected metadata refresh, local notes, reading sessions and goals, safe backup merge, privacy controls, cancellation, and offline relaunch. The separate earlier-baseline live Open Library check retrieved 12 real results in each recommendation lane, including an explicitly explained broader bridge when the narrow query was empty.

The earlier-baseline optional MiniLM check used actual local inference, including cached offline initialization and reranking. Candidate retrieval for that model-only case was synthetic. It established finite 384-dimensional vectors and one plain-language similarity sanity check, not general quality, multilingual accuracy, peak memory, or slow-device performance. The final visual cover-review regression run did not repeat the opt-in live provider/model checks or download another model.

Optional cached assets occupied about **46.2 MB** in that check. This is cache payload, not a measured complete wire-transfer size.

The four example-library screenshots in `docs/qa/` show isolated test data made from public titles, not a personal library. Raw logs, browser traces, environment-specific reports, and measurements are intentionally not published.

The dependency audit reported **4 low-severity build-tool-chain findings**, with no moderate, high, or critical findings. A force-fix that downgraded the PWA plugin was not applied.

Actual iPhone, Android, Safari, Windows hardware, and installed-PWA behavior remain outside these Chromium checks. Run the checks again after dependency or application changes.

## GitHub Pages project path

The final **47-check** run passed under `/vaayana/`: **11 import checks**, **17 cover/photo checks**, and **19 visual cover-review checks**. Import checks exercised format detection, actual/declared counts, unknown authors, cancellation, explicit new-book defaults, review reset, repeated imports, canonical backup round trips, similar-title skip/add-separate decisions, and an older changed-source catalog retaining an imported deletion unless explicitly restored. The guide, examples, and schemas returned valid responses and remained available offline. Choosing or reviewing a catalog did not start metadata lookup or optional model downloads; after an explicitly opted-in user saved new books, automatic cover matching could process them.

The final root and scoped import checks use invented test data. Earlier local-only checks confirmed supplied-catalog provenance, unknown authors, offline import, repetition, and backup round trips without adding personal catalog data to this repository.

Two earlier-baseline production-preview checks also passed under `/vaayana/`: scoped HTML/assets/manifest/icons/notices/service worker, saved books and notes after offline reload, actual 384-dimensional local inference online and after cached offline initialization, and model removal preserving the diary, app shell, and three root-cache sentinels. Neither saw a missing asset, root-path request leak, browser exception, or CSP error.

The earlier deployment/model checks use `tests/e2e/pages/playwright.pages.config.ts` with an explicit `PAGES_QA_URL`. They are distinct from the final import and cover regression checks. Preview evidence is not a substitute for checking the final published HTTPS site.
