# JSON import formats

Vaayana accepts **two different JSON formats** through **Settings → Import**:

1. **Vaayana backup**, created by the app's Export action. It contains saved
   catalog data, personal edits, diary, settings and deletion history.
2. **Book catalog**, a simple external list of titles and authors. It does not
   need Vaayana IDs, reading history, ISBNs or provider metadata.

Import reads the file locally. It never uploads the list or automatically searches
for every book. Previewing does not save books. Review the format, actual count,
warnings, defaults and conflicts, then confirm. Cancel leaves the library alone.

## Book catalog example

These are invented example books, not a reading list:

```json
{
  "total_unique_titles": 2,
  "notes": "An example inventory. Reconstructed text is unverified.",
  "books": [
    {
      "title": "The Lantern Atlas",
      "author": "A. Example",
      "source_images": [1, 2]
    },
    {
      "title": "A Quiet Orchard",
      "author": null,
      "source_images": [3],
      "notes": "The partly visible spine needs checking."
    }
  ]
}
```

### Exact catalog schema

The root must be a JSON **object**, not a bare array. Its only allowed fields are:

| Field | Required | Value |
| --- | --- | --- |
| `books` | Yes | Array of book objects, including an empty array. |
| `total_unique_titles` | No | Non-negative whole number. This is a declared count, not a truncation limit. |
| `notes` | No | Global source/provenance text. |

Each `books` entry has only these allowed fields:

| Field | Required | Value |
| --- | --- | --- |
| `title` | Yes | Non-blank string, at most 1,000 characters. Full title and Unicode are retained. |
| `author` | Yes | String, at most 500 characters, or **`null`** for unknown. Do not invent an author. |
| `source_images` | No | Array of non-negative integer image references. These are indices, not URLs or image uploads. |
| `notes` | No | Entry-specific source/provenance text, including uncertainty. |

An empty/whitespace author string is also treated as unknown while preserving its
original source value. Author strings are not split or guessed.

Global and per-entry notes have a 20,000-character limit. Image arrays have at most
10,000 integer items, each between 0 and 1,000,000,000. A catalog can contain at most
10,000 entries. Every input file is limited to **20 MiB of UTF-8 bytes**, not character
count. The merged library must also remain within the canonical backup limits.
Unknown fields are rejected rather than silently discarded.

If `total_unique_titles` differs from `books.length`, the preview warns explicitly.
**The actual array is authoritative:** no rows are silently truncated, padded,
deduplicated, or rewritten to match the declared number.

### Catalog defaults and uncertainty

The preview lets you choose the initial status (**To read** or **Wishlist**) and
holdings (**unknown**, physical, digital, audiobook, or physical + digital). The data API defaults to To read
and unknown holdings. Choices affect **new entries only**. Existing reading status,
holdings, corrected metadata, notes and personal organization remain unchanged.

A catalog does not establish that a book was read. Import creates no reading
cycles, finish dates, status events or sessions. No ISBN, language, page count,
rating, tag, Layer or online metadata is inferred. Reconstructed spines and notes
remain labeled **unverified**, even when the file itself says “deduplicated.”

Edition-, translation-, revision- and volume-specific titles remain intact.
Different rows are not collapsed because they share an author. Even identical
repeated rows remain separate, with a preview warning.

Exact source-row identities make repeated imports idempotent, even when JSON
whitespace or object-key order changes. Overlapping/reordered source entries keep
their identities; new source provenance may be appended without replacing edits.
Changing bibliographic/source row fields is a different source row, not evidence
that an existing edition should be overwritten.

If a catalog entry has the same normalized saved title, the preview conservatively
asks for confirmation even when authors are combined or written differently. It offers:

- **Keep local** (default): skip that catalog entry.
- **Use import**: add the entry as a **separate book**, not a merge or replacement.

A previously deleted catalog entry requires an explicit restore decision for a
different older snapshot. Reimporting an already recorded file does not resurrect
it. Import choices never automatically combine similarly titled books or editions.
An opaque, title-family deletion hint also catches older variants with different
photo indices or entry notes. This is an ambiguity warning, never proof of edition
identity or an automatic merge. The deletion hint retains no old title or note text.

### Where source information goes

Original title, author (including `null`), image indices, per-entry notes and an
unverified marker are stored as edition import provenance. Global notes, the
declared/actual count and unknown-author count are retained once in the source's
import receipt. Source notes are **not** silently put into private reading notes
or treated as verified publisher facts. A normal Vaayana export/import round trip
preserves all these source fields.

## Vaayana backup

Create backups using **Export**. Do not rename external catalog fields to imitate a
backup or manually invent UUIDs/revisions.

A canonical backup has these root fields:

- `format: "vaayana"`
- `formatVersion: 1`
- `schemaVersion: 1`, `2`, `3` or `4` (current exports use `4`)
- `exportId`, `sourceLibraryId`, `exportedAt`
- `entities`, containing the supported named stores and typed records

Canonical backups retain their stricter field, version, relationship, HTTPS URL,
UUID, checksum, revision and tombstone checks. A malformed backup is **not**
reinterpreted as a catalog to bypass those checks. Unknown versions/fields do not
silently import. Exported files contain sensitive diary data and are not encrypted.

### Audiobooks and external identifiers in schema 4

Schema 4 adds `"audio"` as a holding format next to `"physical"` and `"digital"`,
and two edition identifier schemes: `asin` (10 uppercase letters or digits) and
`goodreads` (a numeric Goodreads book ID). The IndexedDB upgrade does not rewrite
any stored rows. Schema 1, 2 and 3 backups still import and are upgraded in memory;
a file that claims an older schema but contains audio holdings or these identifiers
is rejected rather than reinterpreted.

### Uploaded and fetched covers in schema 3

Version 3 adds the portable `coverStates` store, keyed by a stable UUID and related
to one work. A chosen provider cover contains only an Open Library cover ID,
source and retrieval date. A local uploaded cover contains a prepared JPEG,
dimensions and byte count. Original source filenames and EXIF metadata are not
retained. Uploaded photos take precedence; removing one preserves the record's
revision history and reveals any provider/bibliographic fallback.

The UI accepts JPEG, PNG or WebP input up to **10 MiB / 24 million pixels**, then
decodes and re-encodes it as JPEG with at most **512 pixels on the longest edge**.
It targets **32 KiB** with a hard **64 KiB** normalized-photo limit. Only that
prepared raster is saved. SVG, GIF, HEIC, arbitrary image/data URLs, EXIF-bearing
JPEGs and malformed/incomplete JPEG headers are not portable upload formats.
Import validates bounded JPEG segments, real quantization/Huffman definitions,
component/table references, supported scan structure, actual dimensions and bytes.
The canonical base64 exception applies only to
`entities.coverStates[].uploaded.jpegBase64`, with a maximum of 87,384 characters;
it does not relax text limits or accept other image strings.

All normalized photos share an **8 MiB total** budget, while the entire portable
backup still must fit **20 MiB of UTF-8**. Base64 adds about one third: 128 photos at
the maximum 64 KiB consume approximately 10.67 MiB of JSON image strings, before
records and diary. The exact whole-library serializer is checked before each
cover save or import commit. An over-limit or quota-failed operation retains the
previous photo and library. No image data is silently dropped to meet a limit.

Photos are sensitive and unencrypted in exported backups. Image bytes are never
sent to bibliographic services. Shelf snapshots expose a descriptor, not base64;
local photos are retrieved as Blob objects and can render offline with all online
cover settings disabled.

Database upgrades from versions 1/2 add the stores transactionally without deleting
or rebuilding the existing library. Backups from versions 1/2 remain importable,
with an empty cover store added during staging. **Older Vaayana releases cannot
import a version-3 backup**; update the receiving app first. New cover fields are
not disguised as version 2. Public schemas and the exported fictional example
reflect the actual version-3 format.

`coverJobs` and device pause state are operational, **not** portable user data:
claims, attempts, leases, failures and pause controls are not exported or imported.
The automatic-fetch setting is receiver consent. Import never enables it:
a fresh receiver remains off and an existing receiver keeps its own choice,
regardless of settings/conflict choices in the file. With prior explicit opt-in,
newly imported catalog entries may become eligible for the local cover queue.
Catalog import itself creates no reading events or inferred bibliographic facts.

Queue claims are atomic across books/tabs; only one unexpired job may run. Checks
before each request and before saving results use current saved query fields,
attempt ID, lease, device generation, consent and expected cover revision. Pausing,
uploading, deleting or editing the book prevents a stale result from being saved.
Pause survives unrelated edits/reloads/imports. Terminal failed/no-match/cancelled
jobs do not automatically repeat for the same query; use explicit retry/resume.
Expired leases become interrupted/cancelled, never silently reclaimed.

### Visual cover review does not change the backup format

Unresolved cover jobs may retain up to 12 bounded provider options on this device.
They contain cover IDs, canonical provider record keys, titles, authors and factual
match warnings, not image bytes, arbitrary URLs or invented confidence scores.
Options, review explanations and skipped decisions remain in nonportable
`coverJobs`; the backup schema version and the portable stores are unchanged.

Existing unresolved jobs from earlier app versions remain reviewable without
reimporting or resetting the library. Those jobs have no retained options, so the
user must explicitly request **Find options**. Viewing cached text makes no network
requests. Manual lookup requires online access and cover-loading permission, not
automatic-fetch consent, and cannot replace an uploaded photo.

Approving a retained option saves only a provider cover reference through the
existing exact backup-size check. Approval checks the actual saved book query,
current cover revision, attempt and retained candidate membership atomically.
It can save a local reference while temporarily offline if online/cover permissions
remain enabled; switching either permission off blocks it. Approval never changes
bibliography, reading history, tags or organization. Uploaded photos remain protected.
Only the approved provider reference travels in a normal backup.

Skipping is device-local and survives reloads. It changes no library content
revision and cannot trigger automatic retries. A stale query hides its old options
but leaves the saved book available for a new explicit lookup; a new manual claim
can reopen a skipped entry. A skipped in-flight manual request cannot save a late
result. Review retention and skips do not enable any consent or alter import rules.

## Reading library exports

**Settings, Backup, Import from …** reads exports from other reading apps. You can
choose several files at once; nothing is written before you review the preview.

- **Goodreads**: the CSV from My Books, Import and export, Export library. Columns
  used: `Book Id`, `Title`, `Author` (or `Author l-f`), `Additional Authors`, `ISBN`,
  `ISBN13` (the `="..."` wrapping is removed), `My Rating`, `Publisher`,
  `Number of Pages`, `Year Published`, `Date Read`, `Date Added`, `Bookshelves`,
  `Exclusive Shelf`, `My Review`, `Private Notes`, `Read Count`, `Owned Copies`,
  `Binding`. `read` becomes Finished with the read date, `currently-reading`
  Reading, a shelf named like `did-not-finish` Abandoned. Other shelves become tags.
  A holding is added only when `Owned Copies` is above zero, using `Binding` for
  the format.
- **EPUB** (DRM-free, EPUB 2 or 3, several at once): title (the main title when
  marked), creators whose role is author or unspecified, ISBN identifiers,
  language, publisher, date, description and subjects from the package file. The
  embedded cover is converted in the browser to the same small JPEG as an uploaded
  photo and saved as the book's own cover when it has none. Each file adds a
  Digital holding. Unreadable files are skipped with a warning.
- **Amazon "Request your data"** (the ZIP, nested ZIPs inside it, or the loose
  files). Only Kindle and Audible datasets are read; order history,
  `Digital Items.csv` and other purchase records are ignored because they list
  every product, not just books. Within those datasets, any CSV with an `ASIN` and a `Product Name` or `Title` lists books
  (for example `BookRelation.csv`); a CSV with an `ASIN`, a start time
  (`start_timestamp`, `start_time`, `Start Date`) and a duration
  (`total_reading_millis`, `total_reading_milliseconds`, any header naming
  milliseconds, seconds or minutes) adds reading time per day; a column named for
  finishing or completing marks the book Finished; `Digital.Content.Ownership`
  JSON separates purchases from Kindle Unlimited or library loans (no holding)
  and samples (left out). Files under an `Audible` folder are audiobooks.
- **Libation** "Export library" CSV or JSON, and **audible-cli**
  `audible library export` TSV, CSV or JSON: ASIN, title, authors, subtitle,
  publisher, language, release date, finished state, percent complete (audible-cli)
  and personal rating and tags (Libation). Podcasts are left out, and Audible Plus
  titles (`Is Audible Plus?`) get no owned holding, like Kindle Unlimited loans.

Matching, in order: a shared ISBN, ASIN or Goodreads ID; otherwise the same full
title (including any subtitle, but ignoring bracketed series notes, genre-only
subtitles such as ": A Novel", leading articles, accents and punctuation) with at
least one shared author surname. A file with no authors (Kindle) never merges on
its own: when exactly one book has that title, the preview offers to add it there
and skips it unless you choose to. Different volumes such as "Notebooks: 1935-1942"
and "Notebooks: 1942-1951" stay separate. When only one side has a subtitle
("Notebooks" and "Notebooks: 1935-1942") the preview asks, and skips the entry
unless you choose to add it to the existing book. A match adds the new format,
identifiers, rating and missing reading history to the existing book. Your edits,
notes and any reading history you recorded are kept, and a format, rating, note or
tag you removed after an earlier import stays removed. A newer export can move a
book forward (Reading to Finished) when only imports wrote its history. A
same-title entry with a missing author is a decision in the preview and is skipped
unless you choose to add it.

## Common errors

- **“Supported formats…”**: the root is neither a Vaayana backup nor an object
  containing `books`. A bare array, CSV, arbitrary JSON or another app's backup is
  not automatically guessed.
- **“Catalog root/entry contains unsupported fields…”**: use only the documented
  fields. The error gives allowed field names, not the contents of your book list.
- **“Requires author…”**: add `"author": null` when the author is unknown.
- **“Invalid JSON…”**: check commas, double quotes and closing brackets. Private
  book text is not quoted in parsing errors.
- **“Declared count differs…”**: a preview warning; all actual entries remain
  eligible for import.
- **“Library changed after this preview…”**: preview the file again so new edits
  and conflicts are included.

Malformed/oversized files, cancelled previews, stale previews and failed storage
writes leave the saved library unchanged. Accepted records and their provenance
commit atomically; retrying a failed commit cannot leave half the catalog saved.
Compact catalogs can expand into several records per book. Preview rejects a
determinably oversized default catalog merge. Both catalog and backup commits check
the exact serialized merged backup, including receipts, mappings, tombstones and
export bookkeeping, before saving anything. Two individually valid files are not
permission to exceed the combined portable-backup limits.

## Application API

`previewImport(text, { status?, formats? })` returns a discriminated preview:

- `format: "vaayana-backup"` or `"book-catalog"`
- `counts`, `warnings`, `conflicts`, `alreadyImported`, `libraryRevision`, `token`
- Catalog only: `source` (actual/declared/unknown-author counts, notes, unverified)
  and `defaults` (status/holdings)
- Catalog conflict entries include a one-based `catalogEntryIndex`.

For catalog previews, counts describe books, not internal work/edition rows.
`commitImport(token, decisions)` is additive for catalogs; omitted decisions preserve
local state. `cancelImport(token)` discards the staged preview.
