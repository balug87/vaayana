# Vaayana

A warm, private reading library for physical and digital books. Catalog your collection, keep a reading journal, set gentle goals, and discover something worth your time.

Originally described as a reading-list application that catalogs physical and digital libraries, finds and refreshes book metadata, maintains reading goals, and suggests books based on reading history.

## Open the live app

**https://balug87.github.io/vaayana/**

GitHub Pages serves the static application, not your library. Books and notes remain in your browser. The hosted app and a local copy have separate storage; export and import a backup to transfer intentionally. Opening a new address does not move or erase the old library.

## Open it on this computer

Node.js 22.12 or later and Git are required.

1. Open **Terminal** on your Mac.
2. Copy these commands, paste them into Terminal, and press Return:

   ```sh
   git clone https://github.com/balug87/vaayana.git
   cd vaayana
   npm ci
   npm start
   ```

3. Once Terminal says the app is ready, open **http://127.0.0.1:4173** in your browser.
4. Keep that Terminal window open while the local preview runs. Press **Control+C** there when you want to stop it.

`npm start` builds a production copy, including its offline service worker, and serves it only on this computer. It does not deploy anything or create a paid resource. If port 4173 is occupied, stop the existing Vaayana preview rather than changing ports casually.

**Keep using the same address.** `127.0.0.1:4173`, `localhost:4173`, another port, a different browser/profile, and the hosted URL can each have separate local libraries. Export and import to move a library intentionally.

For later launches, open Terminal in the existing project folder and run `npm start`. For development only, `npm run dev` opens a local Vite server, normally at http://127.0.0.1:5173. Offline installation is tested against a production build, not the development server.

## Start with one book

- Click **Add a book → Enter manually**, or explicitly enable online lookup to search by title, author, or ISBN and choose an edition.
- Pick physical, digital, or both. A wishlist book need not have an owned copy. Missing ISBNs, covers, or page counts are fine.
- Open a book journal to change its status, organize it with a primary/secondary Layer, edit tags, log pages/minutes or a bookmark, and keep private notes.
- In **Reading**, set an optional goal. Sessions supply pages/minutes; finishing does not count pages twice. Digital percentage is never invented into a page count.
- **Discover** retrieves actual Open Library candidates for two lanes: interest-aligned and interest-expanding. Your explicit interests lead. Consented history signals are broad, visible, removable topics, not raw private purpose text or sensitive labels.
- **Settings → Export backup** downloads a portable JSON file. Keep it somewhere safe and verify it saved.

## Covers for your whole shelf

1. Open **Settings → Book covers**.
2. Turn on **Automatically fetch book covers**. This single, explicit choice also enables **Online lookup** and **Load book covers**. It starts off for new and existing users, even if you previously allowed known cover images.
3. Leave Vaayana open. It checks missing covers on your existing shelf, then newly added or imported books, one provider request at a time. A large shelf can take several minutes. No per-book approval is needed for confident matches.

Only the cover reference changes. Titles, authors, notes, reading history, editions, tags, and other bibliographic facts are not replaced by this process. Known covers and custom photos are skipped. Books without a reliable identifier need an exact, unique title-and-author match; unknown authors, ambiguous matches, missing provider images, and failures remain placeholders instead of guesses.

The same section shows found/already-covered/unmatched/failed/cancelled/remaining counts. **Cancel cover fetching** stays paused across reloads; **Resume cover fetching** continues. **Fetch missing covers** or **Retry unmatched and failed** explicitly revisits unresolved entries. It does not continuously retry failed matches. Internet interruptions pause active work and reconnect safely while the app stays open. If you close the app during an interrupted lookup, that item may need an explicit retry. Storage errors stop processing until you choose an explicit retry.

Turning automatic fetching off stops its lookups and online cover images. Turning **Online lookup** or **Load book covers** off also stops cover work. You can still display already-known covers using your earlier image consent without enabling automatic lookups. Cover images load as they approach the screen, so “found” means a saved cover reference, not that every image has downloaded or will work offline. Cover availability and the exact pictured edition are not guaranteed.

### Visually review uncertain covers

1. Open **Covers** in the main navigation, the **covers to review** line on the shelf, or **Review cover options** in Settings. The count shows books needing a decision. The page has three tabs: **With options** (books that already have pictures to compare), **Needs review**, and **Skipped**. It opens on **With options** when any book has saved pictures; after that the tab stays where you put it. Opening the page or reloading it does **not** search Open Library or Google Books.
2. Compare **Your saved book** with the picture, title, author, source link, and available publication information on each option. A work's first-publication year does not identify a particular edition. Work-level covers are labeled **edition not verified**; there is no invented confidence score or preselected choice.
3. Choose **Approve cover** on the picture you want. Only its cover reference changes, never the book's title, authors, diary, ratings, or reading history. Uploaded photos are protected and do not enter this review list.

The page shows **6 books at a time**, with **6 options initially** and **Show more cover options** up to **12 distinct pictures** per book. Options whose picture does not exist are hidden; a book whose options all lack pictures says so. **Find options** explicitly refreshes one book; **Find options for these books** checks only the visible page, one book at a time. Older unmatched/ambiguous attempts may have no saved pictures: use **Find options** directly, without resetting your database or re-importing the catalog. Unknown-author searches are allowed only after this explicit action and carry a title-only warning. These alternatives are suggestions, not automatically verified matches.

Manual review needs **Online lookup** and **Load book covers**, but does not require automatic fetching. **Enable online lookup and cover previews** enables only those two permissions, not automatic fetching or the optional AI model, and does not start a search. New searches and uncached pictures need internet. With both permissions still enabled, you can approve a previously saved option while offline. Turning either permission off removes online previews and blocks finding/approving; saved option text and **Skip this book** remain available.

**Skip this book** moves it to **Skipped** and prevents automatic retries. It stays skipped across reloads until you explicitly choose **Find options again**. Options and skips are device-local and are not backed up; approved covers are included in normal backups. Editing a book, changing its cover, or adding a photo invalidates old choices rather than letting a stale card overwrite newer work.

### Google Books cover options (optional)

Open Library has no cover for some books. If you have your own Google Books API key, **Settings → Book covers → Google Books cover options** adds Google Books pictures as extra options. It is off until you save a key, and it needs **Online lookup** and **Load book covers** like the rest of cover review.

- Google options are never applied automatically. They appear on the **Covers** page and under **Find cover** in a book, labeled **Google Books**, and change nothing until you choose one.
- With a key saved, Vaayana asks Google whenever it looks for cover options: **Find options**, **Find cover**, and automatic fetching when Open Library has no confident match. If automatic fetching is on, saving or removing the key re-checks books without a cover straight away.
- Each request sends the book's main title (without subtitle), its first author, your key, and this site's address. Google also sees ordinary network information such as your IP address. Requests are spaced about one second apart within a tab; two lookups that start at the same moment can still send back to back. Notes, diary entries, ratings, and photos are never sent.
- Pictures for Google options and approved Google covers load directly from Google's image server each time they are shown, with no page address attached. They are not stored by Vaayana, so an approved Google cover needs internet, **Online lookup**, and **Load book covers** to appear. This picture loading does not need a key.
- A book shows at most **12 options**: Open Library ones first, then up to **6 from Google Books**. When Open Library has many, at least 4 places are kept for Google.
- The key stays in this browser's local storage. It is not exported in backups, so each device needs its own entry. **Remove key** stops Google Books searches. An approved Google cover is kept as a Google Books volume ID, which is included in backups. It keeps loading from Google after you remove the key, and on any device you restore the backup to, whether or not that device has a key; turn off **Load book covers** or choose another cover to stop it.
- Use a key restricted to the address you open Vaayana from (for example `https://balug87.github.io/*`) and to the Books API. Google's quota and terms apply to your key.

### Find a cover or use your own photo

Open an existing book → **Details → Your cover**.

- **Find cover** searches Open Library, and Google Books if a key is saved, for this one book. It also works when the book already has a fetched cover, so you can swap a poor picture for a better one. Choose **Use this cover** on the picture you want; the current one is marked **Current**. Nothing changes until you choose, and the found options also appear on the **Covers** page. It needs **Online lookup** and **Load book covers**. Remove your own photo first if you have one, because a photo is always shown before found covers.
- **Upload photo** stores your own picture. A custom photo always takes priority, including offline and when online cover loading is off. Use **Replace photo** to change it, or **Remove custom cover** to reveal the retained provider cover or placeholder. You do not need to add the book again.

Choose JPEG, PNG, or WebP, up to **10 MiB and 24 megapixels**. HEIC and SVG are not supported. The browser resizes it to at most **512 pixels**, re-encodes a JPEG toward **32 KiB** (hard maximum **64 KiB**), and discards original file metadata such as GPS and the file name. Normalized photos share an **8 MiB** budget and must fit the **20 MiB** full-backup limit. An invalid image, full storage, or a concurrent newer cover leaves the previous cover unchanged.

Your photos stay in local browser storage and are included in exported backups. No photo is sent to Open Library, Google, an AI service, or an application server. Automatic matching sends only book title/author or identifiers to Open Library, and title/first author to Google Books if you saved a key; their image hosts also see cover requests and ordinary network information such as your IP address. This feature does not start recommendations or download the optional AI model.

## Import a book catalog or backup

In **Settings → Import backup or catalog**, choose one of these two JSON formats:

- **Vaayana backup:** an unedited file made by **Export backup**, identified by `"format": "vaayana"` and `"formatVersion": 1`. It carries library records, notes, history, settings, and deletion information.
- **Book catalog:** a JSON object with a `books` array. Every entry needs a non-blank `title` string and an `author` string or `null` when unknown. Optional root fields are `total_unique_titles` and `notes`; optional entry fields are `source_images` (whole-number references, not uploads) and `notes`. A bare array is not accepted.

[Read the full format guide](https://balug87.github.io/vaayana/import-formats/index.html), or see the repository copy at [`public/import-formats/index.html`](public/import-formats/index.html). It includes invented downloadable examples and JSON Schemas for both formats. Exact catalog rules are also in [`src/data/IMPORT_FORMAT.md`](src/data/IMPORT_FORMAT.md).

The catalog preview shows the **actual** entry count, declared total, unknown authors, warnings, and source notes. A mismatched declared total never truncates the list. Choose **To read** or **Wishlist** and unknown/physical/digital/both holdings for **new books only**. Defaults are To read and unknown holdings. No read history, finished dates, tags, Layers, or online facts are invented.

Once **Offline ready** appears, the format guide, examples, and schemas are cached with the app. The inline example and local file import also work without a network connection. Optional model assets remain excluded from this app-shell download.

Similar titles are skipped by default or explicitly added as separate books, never merged over your saved edits. Imported source text stays **unverified**, separate from your personal diary; entry provenance is visible in the book's **Sources** tab. Repeating the same catalog does not duplicate its books. Changing defaults or downloading a pre-import backup refreshes the preview and requires review again. Cancel saves nothing. Choosing a file does not upload the list or start lookups/model downloads. Once reviewed books are saved, automatic cover matching can process them only if you previously enabled that explicit opt-in.

All files are limited to **20 MiB of UTF-8 bytes**. Catalogs support up to **10,000 entries**. Unknown fields and unsupported formats are rejected, not silently discarded. The format guide explains field limits and common errors. Use the app exporter for complete backups, rather than hand-writing their internal IDs and records.

**Update before transferring a new backup.** Current exports use backup format 1, schema 3, including saved cover choices and local photos. The current app still reads schema 1/2 backups, but older app copies cannot read schema 3. On the receiving device, update Vaayana before importing. Network and automatic-cover consent are device-local: importing a backup never turns them on. Keep your original backup if you cannot update yet.

## Privacy and backups

There is no account, telemetry, application backend, remote diary database, or automatic cross-device synchronization. Books, reading history, notes, personal ratings, tags, and Layer decisions live in IndexedDB, the browser's local database.

Online lookup and cover loading start **off**. If enabled, Open Library sees the title/author/ISBN/ASIN/topic query or cover request plus normal network information such as your IP address. Google Books searches happen only after you save your own API key: Google then sees each cover-option search (the main title and first author, or the ISBN or words you type into a cover search; ASINs are not sent to Google), your key, and this site's address, plus your IP address. Approved Google covers, which can also arrive through a backup, load from Google's image server whenever covers are shown, with or without a key; Google then sees those picture requests and your IP address, but no page address. The key is kept in this browser only and is not in backups. If you choose **Use picture link** on a book, Amazon's picture servers (`m.media-amazon.com`, `images-na.ssl-images-amazon.com`, `images-eu.ssl-images-amazon.com`) see that picture request plus normal network information, with no cookies or referrer. Nothing is sent to Amazon otherwise. **Scan barcode** reads the camera on this device, and no picture leaves the browser. Where the browser has no barcode reader of its own, such as Safari on iPhone, the first tap on Scan downloads Vaayana's reader (about 430 kB compressed) from this site; it is not kept for offline use. External review sites see visits when you open their links. Optional model downloads contact Hugging Face and its asset hosts; local inference does not send the text to a remote AI service. All fonts and interface artwork are local/system assets.

Local does **not** mean encrypted, backed up, or protected from someone sharing your unlocked browser profile. Browser eviction, storage clearing, private browsing, device loss, or origin changes can lose data. Installation and persistent-storage permission are not backups.

Exports contain private notes in plaintext. Imports validate version, structure, relationships, identifiers, URLs, and size **before writing**, then show a merge preview and manual conflicts. Local edits/deletions win by default; restore decisions are explicit. Stable identities, deletion records, and import lineage prevent accidental duplication or resurrection from older snapshots. A pre-import export prompts a fresh preview. Limits are 20 MiB total, 50,000 user records, and 100,000 deletion/import-provenance records, with per-field/nesting caps. See `src/data/README.md` for exact behavior.

## Installation and offline use

On supported Chrome/Edge browsers, use the browser's Install action. Safari may offer Add to Dock on Mac or Share → Add to Home Screen on iPhone/iPad. There is no universal install prompt.

**Offline ready** means all required app-shell assets are cached and an active service worker controls the page, not merely that a web page loaded once. Partial/failed setup is labeled Not ready/Error. Once ready, saved books, local search, journal edits, goals, and manual entry work offline. Fresh metadata/recommendations, external reviews, uncached covers, and missing model assets need internet. First-ever offline access cannot install the app.

The local address above is reachable only on this computer. Open the HTTPS live-app link on a phone for hosted access and supported installation. Production builds are static files in `dist/`. Hosting quotas and future pricing are controlled by GitHub, not guaranteed by this app.

The Pages workflow builds with `VAAYANA_BASE_PATH=/vaayana/`. Ordinary `npm start` leaves that variable unset and keeps the local root address unchanged. The app manifest, service-worker scope, assets, notices, and optional runtime URLs follow the selected base path.

## Optional local semantic matching

The app works without AI. In Settings, enable online lookup, read the model notice, check explicit download consent, and choose **Download optional model**. Once real initialization and inference succeed, **Discover → Use semantic matching** reranks retrieved candidates locally.

- Pinned runtime: `@huggingface/transformers@4.3.2` with ONNX Runtime Web `1.31.0-dev.20260914-8d85527a0`, CPU WebAssembly in a dedicated worker.
- Model: `Xenova/all-MiniLM-L6-v2`, revision `751bff37182d3f1213fa05d7196b954e230abad9`, q8, 384 dimensions, 256-wordpiece input limit.
- Approximately **51 MB plus worker assets** before compression/caching: about 23 MB weights, 0.71 MB tokenizer/config, and 26.91 MB local WASM/glue. This is not a peak-memory guarantee.
- Optional worker/WASM assets are excluded from baseline shell precaching and are not fetched before consent. Modes are **Rule-based**, **Downloading**, **Semantic ready**, and **Basic fallback**, never a simulated inference success.
- No chatbot or review generation. It cannot find books outside its supplied candidate corpus. Mobile capability, performance, recommendation quality, and Malayalam/multilingual semantic quality are not guaranteed.
- Removal clears app-owned model caches and vectors, not browser-wide HTTP caches or third-party logs.

License/attribution sources and full copies are in `docs/THIRD_PARTY_NOTICES.md` and `docs/licenses/`. The prebuild step copies them unchanged into `public/notices/`, then `dist/notices/`; Settings links to the bundled notices.

## Reviews and metadata limits

Open Library supplies public metadata and available **Open Library reader rating** averages/counts with source dates. API requests are cached and throttled; automatic missing-cover lookup runs only after explicit opt-in. Coverage and cover-image rights are not guaranteed.

Professional reviews, reader reviews, source rating aggregates, and your notes are separate. Save a review link only after checking it. **Search Goodreads** and **Find a Kirkus review** are search actions, not verified reviews. No scraping, fake snippets, invented consensus, or new Goodreads API-key promise. Full-text review aggregation remains a permission/licensing-gated extension, not a delivered free feature. Google Books is used only for optional cover options with your own key (see **Google Books cover options** above), never for metadata, ratings, reviews, or recommendations.

## Developer checks

```sh
npm run typecheck
npm test
npm run build
npm run test:e2e
```

The end-to-end suite uses Playwright with a production preview on `127.0.0.1:4173` (set `VAAYANA_E2E_PORT` to use another port; a server already on the port is reused only with `VAAYANA_E2E_REUSE=1`; build and test with `VAAYANA_BASE_PATH=/vaayana/` to run the same checks under the GitHub Pages path), fresh browser contexts, deterministic provider fixtures for regressions, and separately labeled opt-in live provider/model checks. A Chromium browser installation may be required: `npx playwright install chromium`.

`npm run test:e2e` rebuilds first, then rewrites the four example screenshots in `docs/qa/`. Discard those changes (`git checkout -- docs/qa`) unless you mean to update them.

The GitHub Pages workflow runs `npm ci`, typecheck, unit tests, and the `/vaayana/` build on every push to `main`, then publishes. It does not run on pull requests and does not run the end-to-end suite, so run all four checks locally before merging, including Dependabot pull requests.

Source ownership/layout:

- `src/App.tsx`, `src/components/`, `src/hooks/`, `src/ui/`: responsive interface and input integration.
- `src/domain/`, `src/data/`: identities, local database, migrations, goals, protected metadata, safe backup/import.
- `src/services/`: provider lookup/discovery, privacy controls, rule suggestions, optional local model worker.
- `src/sw.ts`, `vite.config.ts`: verified app-shell cache and PWA manifest.
- `tests/e2e/`, `docs/VALIDATION.md`: browser checks and the portable validation summary.

## Verification limits

On 2026-12-15, TypeScript checks, **301 unit tests across 28 files**, and the production build passed. The root end-to-end suite has **74 checks**: **72 passed** and **2 intentional opt-in live provider/model checks were skipped**. That includes **22 cover-review checks** (among them Google Books options that only the reader can approve, with the key kept out of backups) and **17 cover/photo checks**, covering fresh choices for older unmatched jobs, explicit approval, durable skips, stale-choice protection, offline thumbnail cancellation, and real Canvas JPEG/PNG/WebP photo preparation and backup transfer. The **47 scoped Pages checks** under `/vaayana/` and the desktop/mobile visual inspection last ran on 2026-11-30, before the Google Books options and **Find cover**, and were not repeated. Earlier baseline checks exercised live metadata and actual local-model inference; those opt-in live checks were not repeated either. No check calls the real Google Books service. See `docs/VALIDATION.md` for coverage and limits rather than treating this README as a universal compatibility claim.

The intended broader matrix is Mac Safari/Chrome, Windows Edge/Chrome/Firefox, iPhone Safari, and midrange Android Chrome. Desktop Chromium and emulated mobile checks do not establish results on actual iPhones, low-memory Android devices, Safari, or Windows hardware. GitHub Pages hosts only static files; no paid backend, app-store packaging, or automatic sync is included.

On 2026-12-15, after the `minimatch` (#1) and `terser` (#4) updates merged, `npm audit` on `main` reported **5 findings: 2 high and 3 moderate**, none critical. None is in code shipped to the browser:

- **High:** `tar` (only under `onnxruntime-node`, the Node.js half of `@huggingface/transformers`; used at install time, never bundled) and `ws` (only under `jsdom` for unit tests).
- **Moderate:** `glob`, and `workbox-build` and `vite-plugin-pwa` through it (PWA build tooling). The cause is this project's own `glob` override in `package.json`, which pins a version inside the advisory range.

Two open pull requests clear most of this: #13 raises the `glob` override (clears all three moderate findings) and #6 updates Transformers.js, which removes `tar`. With both merged, `ws` remains. Re-run `npm audit` after they merge and update this paragraph. This is a dated dependency check, not a promise that software is vulnerability-free; recheck advisories as dependencies evolve.
