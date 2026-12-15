export type ID = string;
export type ReadingStatus = 'wishlist' | 'to-read' | 'reading' | 'paused' | 'finished' | 'abandoned';
export type BookFormat = 'physical' | 'digital' | 'audio';
/** ASIN and Goodreads IDs are edition-level product identifiers from external library exports. */
export type IdentifierScheme = 'isbn' | 'open-library-work' | 'open-library-edition' | 'asin' | 'goodreads';
export type LayerId = 'operating-system' | 'fuel' | 'hardware' | 'mind-expanding' | 'software-applications' | 'screensaver-sandbox';
export type TagKind = 'topic' | 'purpose' | 'mood' | 'context';
export type Origin = 'user' | 'provider' | 'rule' | 'model';
export interface Revision {
  id: ID;
  revision: ID;
  ancestors: ID[];
  createdAt: string;
  updatedAt: string;
}
export interface MetadataFields {
  title: string;
  authors: string[];
  subtitle?: string;
  description?: string;
  publisher?: string;
  publishedDate?: string;
  language?: string;
  pageCount?: number;
  coverId?: number;
  subjects?: string[];
}
/** Provider facts only. Never include diary, notes, purpose, or personal ratings. */
export interface MetadataCandidate extends MetadataFields {
  workId: string;
  editionId?: string;
  isbn: string[];
  subjects: string[];
  firstPublishYear?: number;
  sourceUrl: string;
  fetchedAt: string;
  rating?: { source: 'Open Library reader rating'; average: number; count: number; fetchedAt: string };
}
export interface Work extends Revision { title: string; authors: string[]; preferredEditionId?: ID; initialStatus?: 'to-read' | 'wishlist'; catalogFamilyId?: ID; }
export interface CatalogEntryProvenance {
  catalogId: ID;
  entryId: ID;
  originalTitle: string;
  originalAuthor: string | null;
  sourceImages: number[];
  notes?: string;
  unverified: true;
}
export interface CatalogSource {
  actualCount: number;
  declaredCount?: number;
  unknownAuthorCount: number;
  notes?: string;
  unverified: true;
}
export interface Edition extends Revision { workId: ID; metadata: MetadataFields; catalogProvenance?: CatalogEntryProvenance[]; }
export interface Identifier extends Revision { entityId: ID; entityType: 'work' | 'edition'; scheme: IdentifierScheme; value: string; }
export interface Holding extends Revision { workId: ID; editionId: ID; format: BookFormat; sourceUrl?: string; }
export interface MetadataSnapshot extends Revision { workId: ID; editionId: ID; candidate: MetadataCandidate; acceptedAt: string; }
export interface FieldOverride extends Revision { workId: ID; editionId: ID; field: keyof MetadataFields; value: string | string[] | number; }
export interface ReadingCycle extends Revision { workId: ID; editionId: ID; startedAt: string; finishedAt?: string; status: ReadingStatus; }
export interface StatusEvent extends Revision { workId: ID; cycleId: ID; status: ReadingStatus; occurredAt: string; }
export interface ReadingSession extends Revision { workId: ID; editionId: ID; cycleId: ID; occurredAt: string; pages: number; minutes: number; percent?: number; page?: number; }
export interface Goal extends Revision { metric: 'books' | 'pages' | 'minutes'; target: number; startDate: string; endDate: string; }
export interface Note extends Revision { workId: ID; text: string; }
export interface PersonalRating extends Revision { workId: ID; value: number; }
export interface LayerAssignment extends Revision { workId: ID; primary?: LayerId; secondary: LayerId[]; purpose: string; origin: Origin; label: 'user-selected' | 'tentative' | 'needs-review'; evidence: string; version?: string; pinned: boolean; }
export interface Tag extends Revision { name: string; normalizedName: string; kind: TagKind; aliases: string[]; archived: boolean; pinned: boolean; }
export interface TagAssignment extends Revision { workId: ID; tagId: ID; origin: Origin; sourceRef?: string; version?: string; confidence?: number; state: 'suggested' | 'accepted' | 'rejected'; pinned: boolean; }
export interface TagRedirect extends Revision { fromTagId: ID; toTagId: ID; }
export interface ReviewLink extends Revision { workId: ID; url: string; title: string; source: string; kind: 'professional' | 'reader'; verified: true; verifiedAt: string; }
export interface Interest extends Revision { name: string; }
export interface RecommendationFeedback extends Revision { workKey: string; action: 'dismiss' | 'less-like-this'; topics: string[]; }
export interface RatingSnapshot extends Revision { workId: ID; source: 'open-library'; average: number; count: number; fetchedAt: string; }
export interface Settings {
  autoFetchCovers?: boolean;
  onlineAccess: boolean;
  loadCovers: boolean;
  useLibraryInterests: boolean;
  interests: string[];
  modelConsent: boolean;
  modelVersion?: string;
  reducedMotion: boolean;
  view: 'shelf' | 'list';
  onboardingComplete: boolean;
  lastExportAt?: string;
}
export interface SettingsRecord extends Revision { value: Settings; }
export interface Tombstone extends Revision { table: EntityTable; entityId: ID; deletedRevision: ID; catalogFamilyId?: ID; }
export interface MergeLineage extends Revision { sourceLibraryId: ID; sourceEntityId: ID; localEntityId: ID; sourceRevision: ID; }
export interface ImportReceipt extends Revision { exportId: ID; sourceLibraryId: ID; catalog?: CatalogSource; }
export interface EntityMap {
  coverStates: CoverState;
  works: Work; editions: Edition; identifiers: Identifier; holdings: Holding;
  metadataSnapshots: MetadataSnapshot; fieldOverrides: FieldOverride;
  readingCycles: ReadingCycle; statusEvents: StatusEvent; sessions: ReadingSession;
  goals: Goal; notes: Note; personalRatings: PersonalRating; layerAssignments: LayerAssignment;
  tags: Tag; tagAssignments: TagAssignment; tagRedirects: TagRedirect;
  reviewLinks: ReviewLink; ratingSnapshots: RatingSnapshot; interests: Interest;
  recommendationFeedback: RecommendationFeedback; settings: SettingsRecord;
  tombstones: Tombstone; mergeLineage: MergeLineage; importReceipts: ImportReceipt;
}
export type EntityTable = keyof EntityMap;
export interface Book extends MetadataFields {
  cover?: CoverDescriptor;
  id: ID;
  workId: ID;
  editionId: ID;
  editions: Edition[];
  holdings: Holding[];
  formats: BookFormat[];
  isbn?: string;
  workKey?: string;
  editionKey?: string;
  status: ReadingStatus;
  cycleId?: ID;
  progress: { page?: number; percent?: number; pagesRead: number; minutesRead: number };
  purpose: string;
  primaryLayer?: LayerId;
  secondaryLayers: LayerId[];
  layerAssignment?: LayerAssignment;
  tags: Tag[];
  tagSuggestions: (TagAssignment & { tag: Tag })[];
  notes: string;
  personalRating?: number;
  reviewLinks: ReviewLink[];
  readerRating?: RatingSnapshot;
  metadataSnapshot?: MetadataSnapshot;
  overrides: FieldOverride[];
  catalogProvenance: CatalogEntryProvenance[];
  catalogSources: { catalogId: ID; source: CatalogSource }[];
  createdAt: string;
  updatedAt: string;
}
export interface LibrarySnapshot {
  books: Book[];
  tags: Tag[];
  sessions: ReadingSession[];
  statusEvents: StatusEvent[];
  readingCycles: ReadingCycle[];
  recommendationFeedback: RecommendationFeedback[];
  goals: (Goal & { progress: number })[];
  settings: Settings;
  libraryId: ID;
  revision: number;
}
export interface AddBookInput {
  title: string;
  authors?: string[];
  isbn?: string;
  formats?: BookFormat[];
  status?: ReadingStatus;
  pageCount?: number;
  language?: string;
  publisher?: string;
  publishedDate?: string;
  description?: string;
  sourceUrl?: string;
  purpose?: string;
  primaryLayer?: LayerId;
  secondaryLayers?: LayerId[];
  tagIds?: ID[];
  candidate?: MetadataCandidate;
  workId?: ID;
  allowDuplicate?: boolean;
  updateExistingOrganization?: boolean;
}
export interface UpdateBookInput extends Partial<MetadataFields> {
  editionId?: ID;
  layerLabel?: LayerAssignment['label'];
  layerEvidence?: string;
  notes?: string;
  personalRating?: number | null;
  formats?: BookFormat[];
  purpose?: string;
  primaryLayer?: LayerId | null;
  secondaryLayers?: LayerId[];
  tagIds?: ID[];
}
export interface LogSessionInput {
  workId: ID;
  editionId?: ID;
  occurredAt?: string;
  pages?: number;
  minutes?: number;
  page?: number;
  percent?: number;
}
export interface MetadataDiff { field: keyof MetadataFields; previous: unknown; incoming: unknown; effective: unknown; overridden: boolean; }
export interface BackupDocument {
  format: 'vaayana';
  formatVersion: 1;
  schemaVersion: number;
  exportId: ID;
  sourceLibraryId: ID;
  exportedAt: string;
  entities: { [K in EntityTable]: EntityMap[K][] };
}
export interface ImportConflict {
  id: string;
  table: EntityTable;
  entityId: ID;
  kind: 'changed' | 'deleted' | 'archived' | 'identity';
  description: string;
  defaultDecision: 'keep-local';
  catalogEntryIndex?: number;
  /** Library imports: the incoming title the decision is about. */
  entryTitle?: string;
  /** Library imports: choosing the import adds this entry to the named existing book instead of a new one. */
  mergeInto?: string;
}
export interface CatalogImportOptions { status?: 'to-read' | 'wishlist'; formats?: BookFormat[]; }
export interface ImportPreviewBase {
  token: string;
  sourceLibraryId: ID;
  exportId: ID;
  counts: { added: number; updated: number; unchanged: number; deleted: number };
  conflicts: ImportConflict[];
  alreadyImported: boolean;
  libraryRevision: number;
  warnings: string[];
}
export interface BackupImportPreview extends ImportPreviewBase { format: 'vaayana-backup'; }
export interface CatalogImportPreview extends ImportPreviewBase {
  format: 'book-catalog';
  source: CatalogSource;
  defaults: { status: 'to-read' | 'wishlist'; formats: BookFormat[] };
}
/** Reading-library exports Vaayana can read. */
export type LibrarySourceKind = 'goodreads' | 'epub' | 'kindle' | 'audible';
/** Why an incoming book was attached to a book that already exists. */
export type LibraryMatchRule = 'isbn' | 'asin' | 'goodreads' | 'title-author' | 'title-only';
export interface LibraryImportMatch { incomingTitle: string; existingTitle: string; rule: LibraryMatchRule; sameImport: boolean; }
export interface LibraryImportFile { name: string; source: LibrarySourceKind; description: string; rows: number; }
export interface LibraryImportPreview extends ImportPreviewBase {
  format: 'library-import';
  files: LibraryImportFile[];
  /** Books read from the files, before matching. */
  total: number;
  matches: LibraryImportMatch[];
  /** True when more matches exist than are listed. */
  matchesTruncated: boolean;
}
export type ImportPreview = BackupImportPreview | CatalogImportPreview | LibraryImportPreview;
export type ImportDecisions = Record<string, 'keep-local' | 'use-import'>;

export interface UploadedCover {
  mime: 'image/jpeg';
  width: number;
  height: number;
  byteLength: number;
  jpegBase64: string;
}
export interface ProviderCover { coverId: number; source: 'open-library'; fetchedAt: string; }
/** A cover approved from Google Books: only the volume ID is kept; the picture loads from Google. */
export interface GoogleBooksCover { volumeId: string; fetchedAt: string; }
/** Portable chosen cover only. Jobs, leases and network consent are device-local. */
export interface CoverState extends Revision { workId: ID; uploaded?: UploadedCover; provider?: ProviderCover; google?: GoogleBooksCover; }
export type CoverDescriptor =
  | { kind: 'none'; revision?: string }
  | { kind: 'provider'; coverId: number; revision?: string }
  | { kind: 'google'; volumeId: string; revision?: string }
  | { kind: 'uploaded'; revision: string; mime: 'image/jpeg'; width: number; height: number; byteLength: number };
/** Only bibliographic query fields. Never pass a full Book to cover services. */
export interface CoverLookupTarget {
  workId: ID; editionId: ID; title: string; authors: string[];
  isbn?: string; workKey?: string; editionKey?: string;
  queryFingerprint: string; coverRevision: string | null; cover: CoverDescriptor;
}
export type CoverFailureCode = 'network' | 'no-match' | 'ambiguous' | 'cancelled' | 'interrupted' | 'storage' | 'invalid-result';
/** Fields every cover review option has, whatever its source. */
interface CoverCandidateBase {
  title: string;
  authors: string[];
  evidence: 'isbn-match' | 'asin-match' | 'exact-title-author' | 'title-differs' | 'author-differs' | 'author-unverified' | 'identifier-unconfirmed';
  publishedDate?: string;
}
/** An Open Library option: identified by its numeric cover ID. */
export interface OpenLibraryCoverCandidate extends CoverCandidateBase {
  source: 'open-library';
  coverId: number;
  providerKey: string;
  firstPublishYear?: number;
}
/** A Google Books option: identified by its volume ID. Only shown for review, never applied automatically. */
export interface GoogleBooksCoverCandidate extends CoverCandidateBase {
  source: 'google-books';
  volumeId: string;
}
export type CoverReviewCandidate = OpenLibraryCoverCandidate | GoogleBooksCoverCandidate;
export interface CoverJob {
  workId: ID;
  queryFingerprint: string;
  attemptId: ID;
  generation: number;
  expectedCoverRevision: string | null;
  expectedProviderCoverId?: number | null;
  manual: boolean;
  status: 'running' | 'found' | 'no-match' | 'failed' | 'cancelled';
  startedAt: string;
  leaseUntil: number;
  completedAt?: string;
  failureCode?: CoverFailureCode;
  candidates?: CoverReviewCandidate[];
  reviewDecision?: 'pending' | 'skipped' | 'approved';
  reason?: string;
  responseTruncated?: boolean;
}
export interface CoverReviewIdentity {
  attemptId: ID;
  queryFingerprint: string;
  expectedCoverRevision: string | null;
}
export interface CoverReviewEntry extends CoverReviewIdentity {
  target: CoverLookupTarget;
  candidates: CoverReviewCandidate[];
  decision: 'pending' | 'skipped';
  status: CoverJob['status'];
  failureCode?: CoverFailureCode;
  reason?: string;
  responseTruncated?: boolean;
}
export interface CoverQueueSnapshot { paused: boolean; generation: number; jobs: CoverJob[]; }
export interface CoverLookupClaim { attemptId: ID; target: CoverLookupTarget; }
export type CoverLookupResult =
  | { status: 'found'; coverId: number }
  | { status: 'no-match'; failureCode?: CoverFailureCode; candidates?: CoverReviewCandidate[]; reason?: string; responseTruncated?: boolean }
  | { status: 'failed' | 'cancelled'; failureCode?: CoverFailureCode };
