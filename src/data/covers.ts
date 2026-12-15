import type { CoverDescriptor, CoverJob, CoverLookupClaim, CoverLookupResult, CoverLookupTarget, CoverQueueSnapshot, CoverReviewEntry, CoverReviewIdentity, CoverState, ID } from '../domain/types';
import { db, DEFAULT_SETTINGS, getMeta, mutate, newId, readEntities, stamp } from './db';
import { COVER_LIMITS, base64ToCoverBytes, bytesToBase64, validateCoverJpeg } from './cover-validation';
import { serializePortableBackup } from './portable-backup';
import { assert, textValue } from './validation';
import { COVER_MATCHER_VERSION } from '../services/covers';
import { GOOGLE_VOLUME_ID, candidateKey } from '../domain/cover-options';
export { COVER_LIMITS } from './cover-validation';

const jobs = () => db.table<CoverJob, string>('coverJobs');
interface QueueControl { key: string; paused: boolean; generation: number; }
const controls = () => db.table<QueueControl, string>('meta');
async function control(): Promise<QueueControl> {
  return (await controls().get('cover-queue')) ?? { key: 'cover-queue', paused: false, generation: 0 };
}
async function preferences() {
  return { ...DEFAULT_SETTINGS, ...(await db.entity('settings').get('preferences'))?.value };
}
const coverRevision = (state?: CoverState) => state?.revision ?? null;
const providerCoverId = (current: CoverLookupTarget) => current.cover.kind === 'provider' ? current.cover.coverId : null;
const sameCover = (job: CoverJob, current: CoverLookupTarget) => job.expectedCoverRevision === current.coverRevision &&
  (job.expectedProviderCoverId === undefined || job.expectedProviderCoverId === providerCoverId(current));
const reviewable = (job: CoverJob, current: CoverLookupTarget) => current.cover.kind !== 'uploaded' &&
  ['no-match', 'failed', 'cancelled'].includes(job.status) && job.reviewDecision !== 'approved' &&
  (current.cover.kind === 'none' || job.manual);
function validateReviewMetadata(result: Extract<CoverLookupResult, { status: 'no-match' }>): Pick<CoverJob, 'candidates' | 'reason' | 'responseTruncated'> {
  const metadata: Pick<CoverJob, 'candidates' | 'reason' | 'responseTruncated'> = {};
  if (result.reason !== undefined) { textValue(result.reason, 'cover review reason', 500); metadata.reason = result.reason; }
  if (result.responseTruncated !== undefined) {
    assert(typeof result.responseTruncated === 'boolean', 'Invalid cover review truncation flag.');
    metadata.responseTruncated = result.responseTruncated;
  }
  if (result.candidates !== undefined) {
    assert(Array.isArray(result.candidates) && result.candidates.length <= 12, 'A cover review may contain at most 12 candidates.');
    const ids = new Set<string>();
    metadata.candidates = [];
    for (const candidate of result.candidates) {
      assert(candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(candidate)), 'Invalid cover review candidate.');
      // Each source has its own exact set of fields.
      const google = candidate.source === 'google-books';
      assert(google || candidate.source === 'open-library', 'Invalid cover review source.');
      const required = google ? ['volumeId', 'source', 'title', 'authors', 'evidence'] : ['coverId', 'source', 'providerKey', 'title', 'authors', 'evidence'];
      const optional = google ? ['publishedDate'] : ['firstPublishYear', 'publishedDate'];
      assert(required.every((key) => Object.hasOwn(candidate, key)) &&
        Object.keys(candidate).every((key) => required.includes(key) || optional.includes(key)), 'Invalid cover review candidate fields.');
      if (candidate.source === 'google-books') {
        // Google Books: a volume ID only; the picture address is built from it.
        assert(typeof candidate.volumeId === 'string' && GOOGLE_VOLUME_ID.test(candidate.volumeId), 'Invalid Google Books volume ID.');
      } else {
        assert(Number.isSafeInteger(candidate.coverId) && candidate.coverId > 0 && candidate.coverId <= 1_000_000_000, 'Invalid cover review ID.');
        textValue(candidate.providerKey, 'cover review provider key', 100);
        assert(/^\/(?:works\/OL\d+W|books\/OL\d+M)$/.test(candidate.providerKey), 'Invalid cover review provider key.');
      }
      // No option twice, across both sources.
      assert(!ids.has(candidateKey(candidate)), 'Repeated cover review option.');
      ids.add(candidateKey(candidate));
      textValue(candidate.title, 'cover review title', 1000);
      assert(candidate.title.trim().length > 0, 'Invalid cover review title.');
      assert(Array.isArray(candidate.authors) && candidate.authors.length <= 20, 'Invalid cover review authors.');
      for (const author of candidate.authors) textValue(author, 'cover review author', 500);
      assert(['isbn-match', 'asin-match', 'exact-title-author', 'title-differs', 'author-differs', 'author-unverified', 'identifier-unconfirmed'].includes(candidate.evidence), 'Invalid cover review evidence.');
      if (candidate.source === 'open-library' && candidate.firstPublishYear !== undefined) assert(Number.isSafeInteger(candidate.firstPublishYear) &&
        candidate.firstPublishYear >= 1 && candidate.firstPublishYear <= 9999, 'Invalid cover review year.');
      if (candidate.publishedDate !== undefined) {
        // Open Library dates belong to an edition; Google Books volumes are editions.
        assert(candidate.source === 'google-books' || candidate.providerKey.startsWith('/books/'), 'Only an edition can have a cover review publication date.');
        textValue(candidate.publishedDate, 'cover review publication date', 100);
      }
      metadata.candidates.push({ ...candidate, authors: [...candidate.authors] });
    }
  }
  return metadata;
}
export function describeCover(state?: CoverState, bibliographicCoverId?: number): CoverDescriptor {
  if (state?.uploaded) {
    const { mime, width, height, byteLength } = state.uploaded;
    return { kind: 'uploaded', revision: state.revision, mime, width, height, byteLength };
  }
  if (state?.google) return { kind: 'google', volumeId: state.google.volumeId, revision: state.revision };
  const coverId = state?.provider?.coverId ?? bibliographicCoverId;
  return coverId ? { kind: 'provider', coverId, ...(state ? { revision: state.revision } : {}) } :
    { kind: 'none', ...(state ? { revision: state.revision } : {}) };
}
/** Recompute from saved effective bibliography, never trust a service-supplied fingerprint. */
async function target(workId: ID): Promise<CoverLookupTarget | undefined> {
  const work = await db.entity('works').get(workId);
  if (!work) return;
  const editions = await db.entity('editions').where('workId').equals(workId).toArray();
  const edition = editions.find((row) => row.id === work.preferredEditionId) ??
    editions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
  if (!edition) return;
  const provider = await db.entity('metadataSnapshots').where('editionId').equals(edition.id).first();
  const overrides = await db.entity('fieldOverrides').where('workId').equals(workId).toArray();
  const metadata = { ...edition.metadata, ...provider?.candidate };
  for (const row of overrides) if (row.editionId === edition.id) Object.assign(metadata, { [row.field]: row.value });
  const identifiers = await db.entity('identifiers').where('entityId').anyOf([workId, edition.id]).toArray();
  const isbn = identifiers.find((row) => row.scheme === 'isbn')?.value;
  const workKey = identifiers.find((row) => row.scheme === 'open-library-work')?.value;
  const editionKey = identifiers.find((row) => row.scheme === 'open-library-edition')?.value;
  const state = await db.entity('coverStates').where('workId').equals(workId).first();
  // The matcher version is part of the fingerprint: new matching rules look up old no-match books once more.
  const queryFingerprint = JSON.stringify([`cover-v${COVER_MATCHER_VERSION}`, edition.id, metadata.title, metadata.authors, isbn ?? null, workKey ?? null, editionKey ?? null]);
  return { workId, editionId: edition.id, title: metadata.title, authors: metadata.authors,
    ...(isbn ? { isbn } : {}), ...(workKey ? { workKey } : {}), ...(editionKey ? { editionKey } : {}),
    queryFingerprint, coverRevision: coverRevision(state), cover: describeCover(state, metadata.coverId) };
}
export async function getCoverTargets(): Promise<CoverLookupTarget[]> {
  return db.transaction('r', db.tables, async () => {
    const result: CoverLookupTarget[] = [];
    for (const work of await db.entity('works').toArray()) { const current = await target(work.id); if (current) result.push(current); }
    return result;
  });
}
export async function getCoverQueueSnapshot(): Promise<CoverQueueSnapshot> {
  return db.transaction('r', db.table('coverJobs'), db.meta, async () => {
    const { paused, generation } = await control();
    return { paused, generation, jobs: await jobs().toArray() };
  });
}
/** Operational review data only. Reading this list never fetches or changes the library. */
export async function getCoverReviewEntries(options: { includeSkipped?: boolean } = {}): Promise<CoverReviewEntry[]> {
  return db.transaction('r', db.tables, async () => {
    const entries: CoverReviewEntry[] = [];
    for (const job of await jobs().toArray()) {
      const current = await target(job.workId);
      if (!current || !reviewable(job, current) || job.reviewDecision === 'skipped' && !options.includeSkipped) continue;
      const fresh = current.queryFingerprint === job.queryFingerprint && sameCover(job, current);
      entries.push({ target: current, attemptId: job.attemptId, queryFingerprint: current.queryFingerprint,
        expectedCoverRevision: current.coverRevision, status: job.status, candidates: fresh ? job.candidates ?? [] : [],
        decision: job.reviewDecision === 'skipped' ? 'skipped' : 'pending',
        ...(job.failureCode ? { failureCode: job.failureCode } : {}),
        ...(fresh && job.reason !== undefined ? { reason: job.reason } : {}),
        ...(fresh && job.responseTruncated !== undefined ? { responseTruncated: job.responseTruncated } : {}) });
    }
    return entries.sort((a, b) => a.target.title.localeCompare(b.target.title) || a.target.workId.localeCompare(b.target.workId));
  });
}
export async function skipCoverReview(workId: ID, input: CoverReviewIdentity): Promise<{ applied: boolean }> {
  return db.transaction('rw', db.tables, async () => {
    const job = await jobs().get(workId), current = await target(workId);
    if (!job || !current || !(reviewable(job, current) || job.status === 'running' && job.manual && current.cover.kind !== 'uploaded') ||
      job.attemptId !== input.attemptId ||
      current.queryFingerprint !== input.queryFingerprint || current.coverRevision !== input.expectedCoverRevision ||
      job.reviewDecision === 'skipped') return { applied: false };
    const fresh = current.queryFingerprint === job.queryFingerprint && sameCover(job, current);
    const { candidates, reason, responseTruncated, ...previous } = job;
    await jobs().put({ ...previous, queryFingerprint: current.queryFingerprint, expectedCoverRevision: current.coverRevision,
      expectedProviderCoverId: providerCoverId(current), reviewDecision: 'skipped',
      ...(job.status === 'running' ? { status: 'cancelled' as const, failureCode: 'cancelled' as const, completedAt: new Date().toISOString() } : {}),
      ...(fresh && candidates !== undefined ? { candidates } : {}),
      ...(fresh && reason !== undefined ? { reason } : {}),
      ...(fresh && responseTruncated !== undefined ? { responseTruncated } : {}) });
    return { applied: true };
  });
}
/** What an approval replaced, so the reader can undo it while nothing else has changed the cover. */
export interface CoverApprovalUndo {
  workId: ID; attemptId: ID; approvedRevision: string;
  previous: { provider?: CoverState['provider']; google?: CoverState['google'] };
}
export async function approveCoverCandidate(workId: ID, input: CoverReviewIdentity & { optionKey: string }): Promise<{ applied: boolean; undo?: CoverApprovalUndo }> {
  return db.transaction('rw', db.tables, async () => {
    const job = await jobs().get(workId), current = await target(workId), settings = await preferences();
    if (!job || !current || job.status !== 'no-match' || !reviewable(job, current) ||
      job.reviewDecision === 'skipped' || job.attemptId !== input.attemptId ||
      job.queryFingerprint !== input.queryFingerprint || current.queryFingerprint !== input.queryFingerprint ||
      job.expectedCoverRevision !== input.expectedCoverRevision || !sameCover(job, current) ||
      !settings.onlineAccess || !settings.loadCovers) return { applied: false };
    const candidate = validateReviewMetadata({ status: 'no-match', candidates: job.candidates ?? [] }).candidates!
      .find((row) => candidateKey(row) === input.optionKey);
    if (!candidate) return { applied: false };
    const previous = await db.entity('coverStates').where('workId').equals(workId).first();
    const fetchedAt = new Date().toISOString();
    // Google: keep any Open Library cover underneath. Open Library: replaces any earlier Google choice.
    const approved = stamp(candidate.source === 'google-books'
      ? { workId, ...(previous?.provider ? { provider: previous.provider } : {}), google: { volumeId: candidate.volumeId, fetchedAt } }
      : { workId, provider: { coverId: candidate.coverId, source: candidate.source, fetchedAt } }, previous);
    await putPortableCover(approved);
    const meta = await getMeta();
    await db.meta.put({ ...meta, revision: meta.revision + 1 });
    await jobs().put({ ...job, status: 'found', reviewDecision: 'approved' });
    return { applied: true, undo: { workId, attemptId: job.attemptId, approvedRevision: approved.revision,
      previous: { ...(previous?.provider ? { provider: previous.provider } : {}), ...(previous?.google ? { google: previous.google } : {}) } } };
  });
}
/**
 * Undo one approval from this session: puts back the cover it replaced and returns the book to review
 * with the same options. Refused (applied: false) when anything changed the cover or the book since.
 * The restored cover gets a new revision, so an older backup cannot bring the approved cover back.
 */
export async function undoCoverApproval(undo: CoverApprovalUndo): Promise<{ applied: boolean }> {
  return db.transaction('rw', db.tables, async () => {
    const job = await jobs().get(undo.workId), state = await db.entity('coverStates').where('workId').equals(undo.workId).first();
    if (!job || !state || job.status !== 'found' || job.reviewDecision !== 'approved' || job.attemptId !== undo.attemptId ||
      state.revision !== undo.approvedRevision || state.uploaded) return { applied: false };
    const restored = stamp({ workId: undo.workId, ...(undo.previous.provider ? { provider: undo.previous.provider } : {}),
      ...(undo.previous.google ? { google: undo.previous.google } : {}) }, state);
    await putPortableCover(restored);
    const meta = await getMeta();
    await db.meta.put({ ...meta, revision: meta.revision + 1 });
    const current = await target(undo.workId);
    if (!current) return { applied: false };
    // Back to an answered lookup with its saved options, tied to the restored cover.
    await jobs().put({ ...job, status: 'no-match', reviewDecision: 'pending', expectedCoverRevision: current.coverRevision,
      expectedProviderCoverId: providerCoverId(current) });
    return { applied: true };
  });
}
export async function setCoverQueuePaused(paused: boolean): Promise<void> {
  assert(typeof paused === 'boolean', 'Invalid cover queue setting.');
  await db.transaction('rw', db.table('coverJobs'), db.meta, async () => {
    const current = await control();
    if (current.paused === paused) return;
    await controls().put({ ...current, paused, generation: current.generation + 1 });
    if (paused) for (const job of await jobs().where('status').equals('running').toArray()) {
      await jobs().put({ ...job, status: 'cancelled', failureCode: 'cancelled', completedAt: new Date().toISOString() });
    }
  });
}
async function cancelJob(workId: ID): Promise<void> {
  const job = await jobs().get(workId);
  if (job?.status === 'running') await jobs().put({ ...job, status: 'cancelled', failureCode: 'cancelled', completedAt: new Date().toISOString() });
}
async function putPortableCover(state: CoverState): Promise<void> {
  const entities = await readEntities();
  entities.coverStates = [...entities.coverStates.filter((row) => row.workId !== state.workId), state];
  serializePortableBackup((await getMeta()).libraryId, entities, 'The cover change');
  await db.entity('coverStates').put(state);
}
export async function saveUploadedCover(workId: ID, input: { jpeg: Blob }, options: { expectedCoverRevision: string | null }): Promise<void> {
  assert(input.jpeg instanceof Blob && input.jpeg.type === 'image/jpeg', 'Choose a JPEG, PNG, or WebP photo and let Vaayana prepare it first.');
  assert(input.jpeg.size <= COVER_LIMITS.photoBytes, 'Prepared cover must be at most 64 KiB. Try a smaller photo.');
  const bytes = new Uint8Array(await input.jpeg.arrayBuffer());
  const { width, height } = validateCoverJpeg(bytes);
  const uploaded = { mime: 'image/jpeg' as const, width, height, byteLength: bytes.length, jpegBase64: bytesToBase64(bytes) };
  await mutate(async () => {
    assert(await db.entity('works').get(workId), 'This book no longer exists.');
    const previous = await db.entity('coverStates').where('workId').equals(workId).first();
    assert(options.expectedCoverRevision === coverRevision(previous), 'The cover changed while preparing the photo. Review it and try again.');
    await putPortableCover(stamp({ workId, ...(previous?.provider ? { provider: previous.provider } : {}), ...(previous?.google ? { google: previous.google } : {}), uploaded }, previous));
    await cancelJob(workId);
  });
}
export async function revertUploadedCover(workId: ID, options: { expectedCoverRevision?: string | null } = {}): Promise<void> {
  await mutate(async () => {
    assert(await db.entity('works').get(workId), 'This book no longer exists.');
    const previous = await db.entity('coverStates').where('workId').equals(workId).first();
    if (options.expectedCoverRevision !== undefined) assert(options.expectedCoverRevision === coverRevision(previous), 'The cover changed. Review it before removing the photo.');
    if (!previous?.uploaded) return;
    // Preserve the record/revision after removal so older backups cannot reinstate bytes.
    await putPortableCover(stamp({ workId, ...(previous.provider ? { provider: previous.provider } : {}), ...(previous.google ? { google: previous.google } : {}) }, previous));
    await cancelJob(workId);
  });
}
export async function getUploadedCoverBlob(workId: ID, expectedCoverRevision?: string): Promise<Blob | undefined> {
  const state = await db.entity('coverStates').where('workId').equals(workId).first();
  if (!state?.uploaded || (expectedCoverRevision !== undefined && expectedCoverRevision !== state.revision)) return;
  const bytes = base64ToCoverBytes(state.uploaded.jpegBase64);
  return new Blob([bytes.buffer as ArrayBuffer], { type: 'image/jpeg' });
}
export async function beginCoverLookup(workId: ID, options: { queryFingerprint: string; manual?: boolean; retry?: boolean }): Promise<CoverLookupClaim | undefined> {
  return db.transaction('rw', db.tables, async () => {
    const settings = await preferences(), queue = await control(), current = await target(workId);
    if (!current || current.queryFingerprint !== options.queryFingerprint || !settings.onlineAccess || !settings.loadCovers ||
      (!options.manual && (!settings.autoFetchCovers || queue.paused)) || current.cover.kind === 'uploaded') return;
    const previous = await jobs().get(workId);
    if (previous?.status === 'running' && previous.leaseUntil > Date.now()) return;
    // WebLocks are service-side leadership; this atomic fallback also works without them.
    if ((await jobs().where('status').equals('running').toArray()).some((job) => job.leaseUntil > Date.now())) return;
    if (previous?.reviewDecision === 'skipped' && !options.manual) return;
    if (previous && previous.queryFingerprint === current.queryFingerprint && !options.retry) return;
    if ((current.cover.kind === 'provider' || current.cover.kind === 'google') && !options.manual) return;
    const attemptId = newId();
    await jobs().put({ workId, queryFingerprint: current.queryFingerprint, attemptId, generation: queue.generation,
      expectedCoverRevision: current.coverRevision, expectedProviderCoverId: providerCoverId(current), manual: Boolean(options.manual), status: 'running',
      startedAt: new Date().toISOString(), leaseUntil: Date.now() + COVER_LIMITS.leaseMs });
    return { attemptId, target: current };
  });
}
async function activeClaim(workId: ID, input: { attemptId: string; queryFingerprint: string }): Promise<CoverJob | undefined> {
  const job = await jobs().get(workId);
  if (!job || job.status !== 'running' || job.attemptId !== input.attemptId || job.queryFingerprint !== input.queryFingerprint) return;
  const settings = await preferences(), queue = await control(), current = await target(workId);
  if (current && current.queryFingerprint === job.queryFingerprint && sameCover(job, current) &&
    current.cover.kind !== 'uploaded' && settings.onlineAccess && settings.loadCovers && job.leaseUntil > Date.now() &&
    queue.generation === job.generation && (job.manual || (settings.autoFetchCovers && !queue.paused))) return job;
}
export async function isCoverLookupClaimActive(workId: ID, input: { attemptId: string; queryFingerprint: string }): Promise<boolean> {
  return db.transaction('r', db.tables, async () => Boolean(await activeClaim(workId, input)));
}
export async function completeCoverLookup(workId: ID, input: { attemptId: string; queryFingerprint: string; result: CoverLookupResult }): Promise<{ applied: boolean }> {
  return db.transaction('rw', db.tables, async () => {
    const job = await jobs().get(workId);
    if (!job || job.status !== 'running' || job.attemptId !== input.attemptId || job.queryFingerprint !== input.queryFingerprint) return { applied: false };
    if (!(await activeClaim(workId, input))) {
      await jobs().put({ ...job, status: 'cancelled', completedAt: new Date().toISOString(), failureCode: 'cancelled' });
      return { applied: false };
    }
    const { result } = input;
    assert(['found', 'no-match', 'failed', 'cancelled'].includes(result.status), 'Invalid cover result.');
    const hasReview = ['candidates', 'reason', 'responseTruncated'].some((key) => Object.hasOwn(result, key));
    assert(!hasReview || result.status === 'no-match', 'Only unresolved cover results may contain review options.');
    const review = result.status === 'no-match' ? validateReviewMetadata(result) : {};
    if (result.status === 'found') {
      assert(Number.isSafeInteger(result.coverId) && result.coverId > 0 && result.coverId <= 1_000_000_000, 'Invalid provider cover ID.');
      const previous = await db.entity('coverStates').where('workId').equals(workId).first();
      await putPortableCover(stamp({ workId, provider: { coverId: result.coverId, source: 'open-library', fetchedAt: new Date().toISOString() } }, previous));
      const meta = await getMeta();
      await db.meta.put({ ...meta, revision: meta.revision + 1 });
    } else if (result.failureCode !== undefined) {
      assert(['network', 'no-match', 'ambiguous', 'cancelled', 'interrupted', 'storage', 'invalid-result'].includes(result.failureCode), 'Invalid cover failure code.');
    }
    await jobs().put({ ...job, status: result.status, completedAt: new Date().toISOString(),
      ...review, ...(hasReview ? { reviewDecision: 'pending' as const } : {}),
      ...(result.status !== 'found' && result.failureCode ? { failureCode: result.failureCode } : {}) });
    return { applied: true };
  });
}
export async function recoverInterruptedCoverLookups(): Promise<void> {
  await db.transaction('rw', db.table('coverJobs'), async () => {
    for (const job of await jobs().where('status').equals('running').toArray()) if (job.leaseUntil <= Date.now()) {
      await jobs().put({ ...job, status: 'cancelled', failureCode: 'interrupted', completedAt: new Date().toISOString() });
    }
  });
}
