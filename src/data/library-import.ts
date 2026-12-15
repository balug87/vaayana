import type {
  BackupDocument, BookFormat, EntityMap, EntityTable, ID, IdentifierScheme, ImportConflict, LibraryImportFile, LibraryImportMatch,
  LibraryImportPreview, LibraryMatchRule, LibrarySourceKind, MetadataFields, ReadingCycle, ReadingStatus, UploadedCover,
} from '../domain/types';
import { ENTITY_TABLES, newId, stamp } from './db';
import { assert, EXTERNAL_IDENTIFIER_PATTERNS, isBookFormat, normalizeIsbn, STATUSES, validDate, validateMetadata } from './validation';
import { CURRENT_BACKUP_SCHEMA } from './backup-validation';
import { stableId } from './stable-id';
import { COVER_LIMITS } from './cover-validation';

export const LIBRARY_IMPORT_LIMITS = { books: 20_000, files: 50, matchesListed: 200 } as const;

/** One book read from an external export, before matching against the library. */
export interface ExternalBook {
  /** Stable identity inside its source, for example "goodreads:123" or "kindle:B0EXAMPLE1". */
  key: string;
  title: string;
  authors: string[];
  isbns?: string[];
  asins?: string[];
  goodreadsId?: string;
  /** The owned copy this row proves, if any. */
  format?: BookFormat;
  metadata?: Omit<Partial<MetadataFields>, 'title' | 'authors' | 'coverId'>;
  reading?: { status: ReadingStatus; startedAt?: string; finishedAt?: string };
  /** Reading or listening time, attached only to a reading cycle this import creates or fills in. */
  sessions?: { occurredAt: string; minutes: number }[];
  rating?: number;
  notes?: string;
  shelves?: string[];
  /** A ready cover, or a function that prepares it only when this book will actually receive it. */
  cover?: UploadedCover | (() => Promise<UploadedCover | undefined>);
  /** Only adds to a book that already has one of these identifiers, such as reading time for a known ASIN. */
  attachOnly?: boolean;
}
export interface ParsedLibraryFile { file: LibraryImportFile; books: ExternalBook[]; warnings: string[]; }

type Entities = { [K in EntityTable]: EntityMap[K][] };
export interface StagedPut { table: EntityTable; row: EntityMap[EntityTable]; conflictId?: string; restoreAncestors?: string[]; }
export interface StagedLibraryImport { preview: LibraryImportPreview; puts: StagedPut[]; document: BackupDocument; }

const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC').toLocaleLowerCase();
const words = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Subtitles that only describe the genre, as stores add them ("Title: A Novel"), say nothing about which book it is. */
const GENERIC_SUBTITLE = /^(a |an )?(novel|novella|memoir|thriller|mystery|romance|story|stories|short stories|novel in stories|true story|fantasy|biography|history)( of suspense)?$|^(a|an) ([\p{L}\p{N}]+ ){1,4}(novel|novella|mystery|thriller|romance)$/u;
function titleParts(title: string): { full: string; main: string } {
  const bare = fold(title).replace(/\s*[([{][^)\]}]*[)\]}]/g, ' ');
  const [head, ...rest] = bare.split(/\s[-–—]\s|:/);
  const main = words(head).replace(/^(the|a|an) /, '');
  const subtitle = words(rest.join(' '));
  const full = subtitle && !GENERIC_SUBTITLE.test(subtitle) ? `${main} ${subtitle}`.trim() : main;
  const fallback = words(fold(title));
  return { full: full || fallback, main: main || fallback };
}
/**
 * Matching key for a title: the whole title including its subtitle, so "Notebooks: 1935-1942" and
 * "Notebooks: 1942-1951" stay apart. Bracketed series notes such as "(The Example Series, #2)",
 * genre-only subtitles such as ": A Novel", leading articles, accents and punctuation are ignored.
 */
export const titleKey = (title: string): string => titleParts(title).full;
/** The title before any subtitle. Used only to suggest a possible match, never to merge on its own. */
export const mainTitleKey = (title: string): string => titleParts(title).main;
/** Matching keys for people: the family name, accepting both "First Last" and "Last, First". */
export function authorKeys(authors: string[]): Set<string> {
  const keys = new Set<string>();
  for (const author of authors) {
    const parts = author.split(',');
    const ordered = parts.length === 2 ? `${parts[1]} ${parts[0]}` : author;
    const tokens = fold(ordered).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ')
      .filter((token) => token.length > 1 && !['jr', 'sr', 'ii', 'iii', 'phd', 'md', 'dr'].includes(token));
    if (tokens.length) keys.add(tokens.at(-1)!);
  }
  return keys;
}
const overlaps = (a: Set<string>, b: Set<string>) => [...a].some((value) => b.has(value));

/** Turns "YYYY/MM/DD", "YYYY-MM-DD" or an ISO timestamp into a validated midday UTC timestamp. */
export function importDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const day = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T ])/.exec(trimmed);
  if (day) {
    const iso = `${day[1]}-${day[2].padStart(2, '0')}-${day[3].padStart(2, '0')}`;
    return validDate(iso) ? `${iso}T12:00:00.000Z` : undefined;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || !/\d{4}/.test(trimmed)) return undefined;
  const iso = new Date(parsed).toISOString();
  return validDate(iso) ? iso : undefined;
}
export function cleanIsbn(value: string | undefined): string | undefined {
  // Goodreads wraps ISBNs as ="0123456789" so spreadsheets keep leading zeros.
  const raw = value?.replace(/^=?"?|"?$/g, '').replace(/^="|"$/g, '').trim();
  if (!raw) return undefined;
  try { return normalizeIsbn(raw); } catch { return undefined; }
}
export const cleanAsin = (value: string | undefined): string | undefined => {
  const asin = value?.trim().toUpperCase();
  return asin && EXTERNAL_IDENTIFIER_PATTERNS.asin.test(asin) ? asin : undefined;
};
export const splitNames = (value: string | undefined): string[] => (value ?? '').split(/\s*[;,&]\s*(?![^()]*\))/)
  .map((name) => name.trim()).filter(Boolean);

interface EditionState { formats: Set<BookFormat>; schemes: Set<IdentifierScheme>; }
interface WorkState {
  workId: ID; title: string; authors: string[]; titleKey: string; mainKey: string; authorKeys: Set<string>; isNew: boolean;
  preferredEditionId: ID; editions: Map<ID, EditionState>; formats: Set<BookFormat>;
  latestCycle?: ReadingCycle; latestCycleSessions: number; finishedDays: Set<string>;
  /** The latest cycle was written only by earlier imports, so a newer export may move it forward. */
  latestCycleImported: boolean;
  importCycleId?: ID; importEvent?: EntityMap['statusEvents']; hasRating: boolean; hasNotes: boolean; hasCover: boolean; tagIds: Set<ID>;
}
type Outcome = 'added' | 'updated' | 'unchanged' | 'merged-new' | 'conflict' | 'unmatched';

function sanitize(book: ExternalBook): ExternalBook | undefined {
  const title = book.title.normalize('NFC').trim().slice(0, 1_000) || (book.attachOnly ? book.key : '');
  if (!title) return undefined;
  const authors = [...new Set(book.authors.map((author) => author.trim().slice(0, 500)).filter(Boolean))].slice(0, 50);
  const metadata: Partial<MetadataFields> = {};
  for (const [field, value] of Object.entries(book.metadata ?? {})) {
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) continue;
    try { validateMetadata({ [field]: value }); Object.assign(metadata, { [field]: value }); } catch { /* Unusable optional facts are left out. */ }
  }
  const reading = book.reading && STATUSES.includes(book.reading.status) ? {
    status: book.reading.status,
    ...(book.reading.startedAt && validDate(book.reading.startedAt) ? { startedAt: book.reading.startedAt } : {}),
    ...(book.reading.finishedAt && validDate(book.reading.finishedAt) ? { finishedAt: book.reading.finishedAt } : {}),
  } : undefined;
  return {
    ...book, title, authors, metadata,
    isbns: [...new Set((book.isbns ?? []).filter((isbn) => /^(978|979)\d{10}$/.test(isbn)))],
    asins: [...new Set((book.asins ?? []).filter((asin) => EXTERNAL_IDENTIFIER_PATTERNS.asin.test(asin)))],
    goodreadsId: book.goodreadsId && EXTERNAL_IDENTIFIER_PATTERNS.goodreads.test(book.goodreadsId) ? book.goodreadsId : undefined,
    format: book.format && isBookFormat(book.format) ? book.format : undefined,
    reading,
    sessions: (book.sessions ?? []).filter((session) => validDate(session.occurredAt) && Number.isFinite(session.minutes) && session.minutes > 0)
      .map((session) => ({ occurredAt: session.occurredAt, minutes: Math.min(Math.round(session.minutes * 10) / 10, 100_000) })),
    rating: book.rating !== undefined && book.rating > 0 && book.rating <= 5 ? book.rating : undefined,
    notes: book.notes?.trim() ? book.notes.trim().slice(0, 20_000) : undefined,
    shelves: [...new Set((book.shelves ?? []).map((shelf) => shelf.trim().slice(0, 100)).filter(Boolean))].slice(0, 50),
  };
}

/**
 * Stages external books against the local library without writing anything.
 *
 * Matching rule, in order: a shared ISBN, ASIN or Goodreads ID attaches the book to that edition.
 * Otherwise the same title key (main title, ignoring subtitle and series notes) plus at least one shared
 * author family name attaches it to that work, adding a holding of the new format. A same-title match
 * where either side has no author is a decision for the reader, never an automatic merge.
 */
export async function stageLibraryImport(files: ParsedLibraryFile[], local: Entities, libraryRevision: number): Promise<StagedLibraryImport> {
  assert(files.length > 0 && files.length <= LIBRARY_IMPORT_LIMITS.files, `Choose between 1 and ${LIBRARY_IMPORT_LIMITS.files} files.`);
  // Rows with authors go first, so a later row without authors (a Kindle file) can match the book they create.
  const books = files.flatMap((file) => file.books.map(sanitize).filter((book): book is ExternalBook => Boolean(book)))
    .map((book, index) => ({ book, index })).sort((a, b) => Number(!a.book.authors.length) - Number(!b.book.authors.length) || a.index - b.index).map(({ book }) => book);
  const fileWarnings = files.flatMap((file) => file.warnings);
  assert(books.length > 0, ['No books were found in the chosen files.', ...fileWarnings.slice(0, 3), ...(fileWarnings.length > 3 ? [`${fileWarnings.length - 3} more files had problems.`] : [])].join(' '));
  assert(books.length <= LIBRARY_IMPORT_LIMITS.books, `An import can include at most ${LIBRARY_IMPORT_LIMITS.books.toLocaleString()} books.`);
  const fingerprint = JSON.stringify(books);
  const sourceLibraryId = await stableId('library-source-v1', [...new Set(files.map((file) => file.file.source))].sort().join(','));
  const exportId = await stableId('library-export-v1', fingerprint);
  const preview: LibraryImportPreview = {
    format: 'library-import', token: newId(), sourceLibraryId, exportId, files: files.map((file) => file.file), total: books.filter((book) => !book.attachOnly).length,
    counts: { added: 0, updated: 0, unchanged: 0, deleted: 0 }, conflicts: [], matches: [], matchesTruncated: false,
    alreadyImported: local.importReceipts.some((receipt) => receipt.exportId === exportId && receipt.sourceLibraryId === sourceLibraryId),
    libraryRevision, warnings: files.flatMap((file) => file.warnings),
  };
  const puts: StagedPut[] = [];
  const document: BackupDocument = { format: 'vaayana', formatVersion: 1, schemaVersion: CURRENT_BACKUP_SCHEMA, exportId, sourceLibraryId,
    exportedAt: new Date().toISOString(), entities: Object.fromEntries(ENTITY_TABLES.map((table) => [table, []])) as unknown as Entities };
  if (preview.alreadyImported) { preview.counts.unchanged = books.length; return { preview, puts, document }; }

  const put = (table: EntityTable, row: EntityMap[EntityTable], conflictId?: string, restoreAncestors?: string[]) => {
    puts.push({ table, row, ...(conflictId ? { conflictId } : {}), ...(restoreAncestors?.length ? { restoreAncestors } : {}) });
    (document.entities[table] as EntityMap[EntityTable][]).push(row);
  };
  const editionsById = new Map(local.editions.map((row) => [row.id, row]));
  const overrides = new Map(local.fieldOverrides.map((row) => [`${row.editionId}:${row.field}`, row.value]));
  const provider = new Map(local.metadataSnapshots.map((row) => [row.editionId, row.candidate]));
  const states = new Map<ID, WorkState>();
  const byTitle = new Map<string, WorkState[]>();
  const byMainTitle = new Map<string, WorkState[]>();
  const byIdentifier = new Map<string, { workId: ID; editionId: ID }>();
  const register = (state: WorkState) => {
    states.set(state.workId, state);
    byTitle.set(state.titleKey, [...(byTitle.get(state.titleKey) ?? []), state]);
    byMainTitle.set(state.mainKey, [...(byMainTitle.get(state.mainKey) ?? []), state]);
  };
  const eventsByCycle = new Map<ID, EntityMap['statusEvents'][]>();
  for (const row of local.statusEvents) eventsByCycle.set(row.cycleId, [...(eventsByCycle.get(row.cycleId) ?? []), row]);
  const importedOnly = async (cycle: ReadingCycle) => {
    const events = eventsByCycle.get(cycle.id) ?? [];
    if (!events.length) return false;
    for (const event of events) if (event.id !== await stableId('library-status-v1', `${cycle.id}:${event.status}`)) return false;
    return true;
  };
  // Anything you deleted after an earlier import stays deleted: stable IDs make it recognisable.
  const removed = new Set(local.tombstones.map((row) => row.entityId));
  const localSessionIds = new Set(local.sessions.map((row) => row.id));
  let keptRemoved = 0;
  const newest = (cycles: ReadingCycle[]) => [...cycles].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  for (const work of local.works) {
    const editions = local.editions.filter((row) => row.workId === work.id);
    if (!editions.length) continue;
    const preferred = editionsById.get(work.preferredEditionId ?? '') ?? editions[0];
    const title = String(overrides.get(`${preferred.id}:title`) ?? provider.get(preferred.id)?.title ?? preferred.metadata.title);
    const authors = (overrides.get(`${preferred.id}:authors`) ?? provider.get(preferred.id)?.authors ?? preferred.metadata.authors) as string[];
    const holdings = local.holdings.filter((row) => row.workId === work.id);
    const cycles = local.readingCycles.filter((row) => row.workId === work.id);
    const latestCycle = newest(cycles);
    register({
      workId: work.id, title, authors, titleKey: titleKey(title), mainKey: mainTitleKey(title), authorKeys: authorKeys(authors), isNew: false, preferredEditionId: preferred.id,
      editions: new Map(editions.map((edition) => [edition.id, {
        formats: new Set(holdings.filter((row) => row.editionId === edition.id).map((row) => row.format)),
        schemes: new Set(local.identifiers.filter((row) => row.entityId === edition.id).map((row) => row.scheme)),
      }])),
      formats: new Set(holdings.map((row) => row.format)), latestCycle,
      latestCycleSessions: latestCycle ? local.sessions.filter((row) => row.cycleId === latestCycle.id).length : 0,
      finishedDays: new Set(cycles.flatMap((row) => row.finishedAt ? [row.finishedAt.slice(0, 10)] : [])),
      latestCycleImported: latestCycle ? await importedOnly(latestCycle) : false,
      hasRating: local.personalRatings.some((row) => row.workId === work.id), hasNotes: local.notes.some((row) => row.workId === work.id),
      hasCover: local.coverStates.some((row) => row.workId === work.id),
      // Any existing pair counts, so a tag you removed (a rejected assignment) is never added again.
      tagIds: new Set(local.tagAssignments.filter((row) => row.workId === work.id).map((row) => row.tagId)),
    });
  }
  for (const row of local.identifiers) {
    const edition = row.entityType === 'edition' ? editionsById.get(row.entityId) : undefined;
    if (edition) byIdentifier.set(`${row.scheme}:${row.value}`, { workId: edition.workId, editionId: edition.id });
  }
  const tombstones = new Map<string, string[]>();
  for (const row of local.tombstones) if (row.table === 'works') tombstones.set(row.entityId, [...(tombstones.get(row.entityId) ?? []), row.revision]);
  const tagsByName = new Map<string, ID>();
  for (const tag of local.tags) if (!tag.archived) for (const name of [tag.normalizedName, ...tag.aliases]) tagsByName.set(fold(name).trim(), tag.id);
  const redirects = new Map(local.tagRedirects.map((row) => [row.fromTagId, row.toTagId]));
  // Embedded covers share the portable photo budget with photos you uploaded.
  let photoBytes = local.coverStates.reduce((total, row) => total + (row.uploaded?.byteLength ?? 0), 0), coversOverBudget = 0, coverFailures = 0;

  const identifiersOf = (book: ExternalBook): [IdentifierScheme, string][] => [
    ...(book.isbns ?? []).map((value) => ['isbn', value] as [IdentifierScheme, string]),
    ...(book.asins ?? []).map((value) => ['asin', value] as [IdentifierScheme, string]),
    ...(book.goodreadsId ? [['goodreads', book.goodreadsId] as [IdentifierScheme, string]] : []),
  ];
  const tagFor = async (name: string, allowCreate: boolean): Promise<ID | undefined> => {
    const normalizedName = name.normalize('NFKC').trim().toLocaleLowerCase();
    let id = tagsByName.get(fold(normalizedName).trim());
    while (id && redirects.has(id)) id = redirects.get(id);
    if (id || !allowCreate) return id;
    // Shelves can number in the dozens, so they are not pinned to the top of your tag list.
    const tag = { ...stamp({ name, normalizedName, kind: 'context' as const, aliases: [], archived: false, pinned: false }), id: await stableId('library-tag-v1', normalizedName) };
    put('tags', tag); tagsByName.set(fold(normalizedName).trim(), tag.id);
    return tag.id;
  };

  /** Adds everything this book proves to a work, never replacing local edits or newer reading history. */
  const merge = async (state: WorkState, book: ExternalBook, matchedEditionId: ID | undefined, conflictId?: string, restoring = false): Promise<boolean> => {
    let changed = false;
    const add = (table: EntityTable, row: EntityMap[EntityTable]) => {
      if (removed.has(row.id) && !restoring) { keptRemoved++; return; }
      put(table, row, conflictId); changed = true;
    };
    let editionId = matchedEditionId;
    if (!editionId && book.format) editionId = [...state.editions].find(([, edition]) => edition.formats.has(book.format!))?.[0];
    if (!editionId && book.format && !state.editions.get(state.preferredEditionId)?.formats.size) editionId = state.preferredEditionId;
    if (!editionId && book.format) {
      // A new kind of copy of a known work, such as the audiobook of a paperback you own, is its own edition.
      const edition = { ...stamp({ workId: state.workId, metadata: { title: book.title, authors: book.authors, ...book.metadata } }), id: await stableId('library-edition-v1', book.key) };
      if (!editionsById.has(edition.id)) { add('editions', edition); editionsById.set(edition.id, edition); }
      state.editions.set(edition.id, { formats: new Set(), schemes: new Set() });
      editionId = edition.id;
    }
    editionId ??= state.preferredEditionId;
    const edition = state.editions.get(editionId)!;
    for (const [scheme, value] of identifiersOf(book)) {
      if (byIdentifier.has(`${scheme}:${value}`) || (edition.schemes.has(scheme) && scheme !== 'asin')) continue;
      add('identifiers', { ...stamp({ entityId: editionId, entityType: 'edition' as const, scheme, value }), id: await stableId('library-identifier-v1', `${scheme}:${value}`) });
      byIdentifier.set(`${scheme}:${value}`, { workId: state.workId, editionId }); edition.schemes.add(scheme);
    }
    if (book.format && !state.formats.has(book.format)) {
      add('holdings', { ...stamp({ workId: state.workId, editionId, format: book.format }), id: await stableId('library-holding-v1', `${state.workId}:${book.format}`) });
      state.formats.add(book.format); edition.formats.add(book.format);
    }
    const reading = book.reading;
    if (reading && !['to-read', 'wishlist'].includes(reading.status)) {
      const latest = state.latestCycle;
      const fresh = !latest || (['to-read', 'wishlist'].includes(latest.status) && !latest.finishedAt && state.latestCycleSessions === 0);
      const anotherFinish = latest?.status === 'finished' && reading.status === 'finished' && reading.finishedAt && !state.finishedDays.has(reading.finishedAt.slice(0, 10));
      const rank = (status: ReadingStatus) => ({ wishlist: 0, 'to-read': 0, reading: 1, paused: 1, abandoned: 2, finished: 2 })[status];
      // A newer export moving a book on (Reading to Finished) updates the history earlier imports wrote, never yours.
      const advance = latest && state.latestCycleImported && !latest.finishedAt && rank(reading.status) > rank(latest.status);
      if (!state.importCycleId && advance) {
        const cycle = stamp({ ...latest, status: reading.status, ...(reading.finishedAt ? { finishedAt: reading.finishedAt } : {}) }, latest) as ReadingCycle;
        add('readingCycles', cycle);
        const event = { ...stamp({ workId: state.workId, cycleId: cycle.id, status: reading.status, occurredAt: reading.finishedAt ?? reading.startedAt ?? cycle.startedAt }),
          id: await stableId('library-status-v1', `${cycle.id}:${reading.status}`) };
        add('statusEvents', event);
        state.importCycleId = cycle.id; state.latestCycle = cycle; state.importEvent = event;
        if (reading.finishedAt) state.finishedDays.add(reading.finishedAt.slice(0, 10));
      } else if (!state.importCycleId && (fresh || anotherFinish)) {
        const startedAt = reading.startedAt ?? reading.finishedAt ?? book.sessions?.[0]?.occurredAt ?? latest?.startedAt ?? new Date().toISOString();
        const fields = { workId: state.workId, editionId: state.preferredEditionId, startedAt, status: reading.status, ...(reading.finishedAt ? { finishedAt: reading.finishedAt } : {}) };
        const cycle: ReadingCycle = fresh && latest ? stamp({ ...latest, ...fields, editionId: latest.editionId }, latest) as ReadingCycle
          : { ...stamp(fields), id: await stableId('library-cycle-v1', `${state.workId}:${book.key}`) } as ReadingCycle;
        add('readingCycles', cycle);
        const event = { ...stamp({ workId: state.workId, cycleId: cycle.id, status: reading.status, occurredAt: reading.finishedAt ?? startedAt }),
          id: await stableId('library-status-v1', `${cycle.id}:${reading.status}`) };
        add('statusEvents', event);
        state.importCycleId = cycle.id; state.latestCycle = cycle; state.importEvent = event;
        if (reading.finishedAt) state.finishedDays.add(reading.finishedAt.slice(0, 10));
      } else if (!conflictId && state.importCycleId && state.latestCycle && state.importEvent) {
        // Only automatic entries combine facts: a decision must never change rows staged without it.
        // Another source for the same book in this import, such as Kindle after Audible: combine what each knows.
        const cycle = state.latestCycle, event = state.importEvent;
        // Finished wins; explicit Reading beats Paused or Abandoned, which are guesses or older states.
        const rank: ReadingStatus[] = ['abandoned', 'paused', 'reading', 'finished'];
        if (rank.indexOf(reading.status) > rank.indexOf(cycle.status)) {
          cycle.status = reading.status; event.status = reading.status;
          if (reading.status !== 'finished') delete cycle.finishedAt;
        }
        if (cycle.status === 'finished' && reading.finishedAt && !cycle.finishedAt) { cycle.finishedAt = reading.finishedAt; state.finishedDays.add(reading.finishedAt.slice(0, 10)); }
        if (reading.startedAt && reading.startedAt < cycle.startedAt) cycle.startedAt = reading.startedAt;
        event.occurredAt = cycle.finishedAt ?? cycle.startedAt;
      }
    }
    if (state.importCycleId && book.sessions?.length) {
      const cycle = state.latestCycle!;
      for (const [index, session] of book.sessions.entries()) {
        const id = await stableId('library-session-v1', `${cycle.id}:${book.key}:${session.occurredAt}:${index}`);
        // A later export repeats earlier days; days already imported are left as they are.
        if (localSessionIds.has(id)) continue;
        add('sessions', { ...stamp({ workId: state.workId, editionId: cycle.editionId, cycleId: cycle.id, occurredAt: session.occurredAt, pages: 0, minutes: session.minutes }), id });
      }
    }
    if (book.rating && !state.hasRating) { add('personalRatings', { ...stamp({ workId: state.workId, value: book.rating }), id: await stableId('library-rating-v1', state.workId) }); state.hasRating = true; }
    if (book.notes && !state.hasNotes) { add('notes', { ...stamp({ workId: state.workId, text: book.notes }), id: await stableId('library-note-v1', state.workId) }); state.hasNotes = true; }
    if (book.cover && !state.hasCover) {
      // Covers are prepared only for books without one, and not at all once the photo budget is spent.
      let cover: UploadedCover | undefined;
      if (COVER_LIMITS.totalPhotoBytes - photoBytes < 1_024) coversOverBudget++;
      else if (typeof book.cover === 'function') { try { cover = await book.cover(); } catch { coverFailures++; } }
      else cover = book.cover;
      if (cover && photoBytes + cover.byteLength > COVER_LIMITS.totalPhotoBytes) coversOverBudget++;
      else if (cover) { add('coverStates', stamp({ workId: state.workId, uploaded: cover })); state.hasCover = true; photoBytes += cover.byteLength; }
    }
    for (const shelf of book.shelves ?? []) {
      const tagId = await tagFor(shelf, !conflictId);
      if (!tagId || state.tagIds.has(tagId)) continue;
      add('tagAssignments', { ...stamp({ workId: state.workId, tagId, origin: 'user' as const, state: 'accepted' as const, pinned: true }), id: await stableId('library-tag-assignment-v1', `${state.workId}:${tagId}`) });
      state.tagIds.add(tagId);
    }
    return changed;
  };
  const create = async (book: ExternalBook, conflictId?: string, restoreAncestors?: string[]): Promise<WorkState> => {
    const [workId, editionId] = await Promise.all([stableId('library-work-v1', book.key), stableId('library-edition-v1', book.key)]);
    const reading = book.reading?.status === 'wishlist' ? 'wishlist' as const : 'to-read' as const;
    put('works', { ...stamp({ title: book.title, authors: book.authors, preferredEditionId: editionId, initialStatus: reading }), id: workId }, conflictId, restoreAncestors);
    put('editions', { ...stamp({ workId, metadata: { title: book.title, authors: book.authors, ...book.metadata } }), id: editionId }, conflictId, restoreAncestors);
    const state: WorkState = { workId, title: book.title, authors: book.authors, titleKey: titleKey(book.title), mainKey: mainTitleKey(book.title), authorKeys: authorKeys(book.authors), isNew: true,
      preferredEditionId: editionId, editions: new Map([[editionId, { formats: new Set(), schemes: new Set() }]]), formats: new Set(),
      latestCycleSessions: 0, finishedDays: new Set(), latestCycleImported: false, hasRating: false, hasNotes: false, hasCover: false, tagIds: new Set() };
    editionsById.set(editionId, { ...stamp({ workId, metadata: { title: book.title, authors: book.authors } }), id: editionId });
    await merge(state, book, editionId, conflictId, Boolean(restoreAncestors?.length));
    return state;
  };
  const listMatch = (book: ExternalBook, state: WorkState, rule: LibraryMatchRule) => {
    if (preview.matches.length < LIBRARY_IMPORT_LIMITS.matchesListed) preview.matches.push({ incomingTitle: book.title, existingTitle: state.title, rule, sameImport: state.isNew });
    else preview.matchesTruncated = true;
  };

  const deferred: { book: ExternalBook; candidates: WorkState[]; possible?: WorkState }[] = [];
  const outcomes: Outcome[] = [];
  /** Outcome positions per existing work, so two files touching one book count it once. */
  const touched = new Map<ID, number[]>();
  for (const book of books) {
    let match: { state: WorkState; editionId?: ID; rule: LibraryMatchRule } | undefined;
    for (const [scheme, value] of identifiersOf(book)) {
      const found = byIdentifier.get(`${scheme}:${value}`);
      if (found && states.has(found.workId)) { match = { state: states.get(found.workId)!, editionId: found.editionId, rule: scheme as LibraryMatchRule }; break; }
    }
    if (book.attachOnly) {
      if (match) { const changed = await merge(match.state, book, match.editionId); outcomes.push(match.state.isNew ? 'merged-new' : changed ? 'updated' : 'unchanged'); touched.set(match.state.workId, [...(touched.get(match.state.workId) ?? []), outcomes.length - 1]); }
      else outcomes.push('unmatched');
      continue;
    }
    const candidates = byTitle.get(titleKey(book.title)) ?? [];
    if (!match) {
      const keys = authorKeys(book.authors);
      const strong = candidates.find((state) => overlaps(state.authorKeys, keys));
      if (strong) match = { state: strong, rule: 'title-author' };
    }
    const workId = await stableId('library-work-v1', book.key);
    if (!match && states.has(workId)) match = { state: states.get(workId)!, rule: 'title-author' };
    if (match) {
      const changed = await merge(match.state, book, match.editionId);
      listMatch(book, match.state, match.rule);
      outcomes.push(match.state.isNew ? 'merged-new' : changed ? 'updated' : 'unchanged');
      touched.set(match.state.workId, [...(touched.get(match.state.workId) ?? []), outcomes.length - 1]);
      continue;
    }
    const keys = authorKeys(book.authors);
    // A file without authors (Kindle) never merges on its own: a single book with the same title,
    // or the same main title when only one side has a subtitle, is offered as a decision.
    const incomingParts = titleParts(book.title);
    const oneSubtitle = (state: WorkState) => incomingParts.full === incomingParts.main || state.titleKey === state.mainKey;
    const sameMain = byMainTitle.get(incomingParts.main) ?? [];
    const authorless = !keys.size ? (candidates.length === 1 ? candidates[0] : !candidates.length && sameMain.length === 1 && oneSubtitle(sameMain[0]) ? sameMain[0] : undefined) : undefined;
    if (authorless?.authorKeys.size) { deferred.push({ book, candidates: [], possible: authorless }); outcomes.push('conflict'); continue; }
    if (candidates.length && (!keys.size || candidates.some((state) => !state.authorKeys.size))) { deferred.push({ book, candidates }); outcomes.push('conflict'); continue; }
    // Same main title and author, but only one side has a subtitle ("Notebooks" and "Notebooks: 1935-1942"):
    // it may be the same book or another volume, so the reader decides.
    const possible = keys.size ? sameMain.find((state) => overlaps(state.authorKeys, keys) && oneSubtitle(state)) : undefined;
    if (possible) { deferred.push({ book, candidates: [], possible }); outcomes.push('conflict'); continue; }
    const deletedRevisions = tombstones.get(workId);
    if (deletedRevisions) { deferred.push({ book, candidates: [] }); outcomes.push('conflict'); continue; }
    register(await create(book));
    outcomes.push('added');
  }
  // Decisions come last, so a skipped entry never owns a record that an automatic entry needs.
  for (const { book, candidates, possible } of deferred) {
    if (possible) {
      const conflictId = `merge:${await stableId('library-decision-v1', book.key)}`;
      if (preview.conflicts.some((conflict) => conflict.id === conflictId)) continue;
      preview.conflicts.push({ id: conflictId, table: 'works', entityId: possible.workId, kind: 'identity', defaultDecision: 'keep-local', entryTitle: book.title,
        mergeInto: possible.title, description: book.authors.length
          ? `"${book.title}" has the same author and main title as "${possible.title}", but only one of them has a subtitle, so it may be another volume. Skip it, or add it to "${possible.title}".`
          : `"${book.title}" has the same title as "${possible.title}", but this file names no author, so it may be a different book. Skip it, or add it to "${possible.title}".` });
      await merge(possible, book, undefined, conflictId);
      continue;
    }
    const workId = await stableId('library-work-v1', book.key);
    const deletedRevisions = tombstones.get(workId);
    const conflictId = `works:${workId}`;
    if (preview.conflicts.some((conflict) => conflict.id === conflictId)) continue;
    const conflict: ImportConflict = {
      id: conflictId, table: 'works', entityId: workId, kind: deletedRevisions ? 'deleted' : 'identity', defaultDecision: 'keep-local', entryTitle: book.title,
      description: deletedRevisions ? 'You deleted this book earlier. Keep it deleted, or restore it from this file.' :
        `This title matches ${candidates.map((state) => `"${state.title}"`).slice(0, 3).join(', ')} but an author is missing, so it was not merged automatically. Skip it, or add it as a separate book.`,
    };
    preview.conflicts.push(conflict);
    await create(book, conflictId, deletedRevisions);
  }
  for (const positions of touched.values()) {
    const updated = positions.filter((position) => outcomes[position] === 'updated');
    // Counted in books: one updated book is one update, and its other entries are not "already up to date".
    for (const position of positions) if (outcomes[position] === 'unchanged' && updated.length) outcomes[position] = 'merged-new';
    for (const position of updated.slice(1)) outcomes[position] = 'merged-new';
  }
  for (const outcome of outcomes) if (outcome === 'added' || outcome === 'updated' || outcome === 'unchanged') preview.counts[outcome]++;
  if (keptRemoved) preview.warnings.push(`${keptRemoved} ${keptRemoved === 1 ? 'record you removed' : 'records you removed'} after an earlier import (such as a format, rating or note) will stay removed.`);
  if (coverFailures) preview.warnings.push(`${coverFailures} embedded ${coverFailures === 1 ? 'cover' : 'covers'} could not be read and ${coverFailures === 1 ? 'was' : 'were'} left out.`);
  if (coversOverBudget) preview.warnings.push(`${coversOverBudget} embedded ${coversOverBudget === 1 ? 'cover was' : 'covers were'} left out because stored cover photos would pass the 8 MiB limit.`);
  const unmatched = outcomes.filter((outcome) => outcome === 'unmatched').length;
  if (unmatched) preview.warnings.push(`Reading time for ${unmatched} ${unmatched === 1 ? 'item' : 'items'} was left out because no title for ${unmatched === 1 ? 'its ASIN' : 'their ASINs'} is in these files or your library. Include the export file that lists titles.`);
  const merged = outcomes.filter((outcome) => outcome === 'merged-new').length;
  if (merged) preview.warnings.push(`${merged} ${merged === 1 ? 'entry describes' : 'entries describe'} a book that appears more than once in these files and will be combined into one book.`);
  return { preview, puts, document };
}
