export type UserRole = 'student' | 'reviewer';

export type AcceptedFileType = 'pdf' | 'zip';

export type LatePolicy = 'allow_late' | 'block_late';

export type SubmissionStatus =
  | 'not_submitted'
  | 'submitted'
  | 'revision_requested'
  | 'reviewed';

export type ReviewDecisionType = 'reviewed' | 'revision_requested';

export type SimilarityStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  initials: string;
  role: UserRole;
  courseIds: string[];
}

export interface Course {
  id: string;
  code: string;
  title: string;
  term: string;
  timezone: string;
}

export interface Assignment {
  id: string;
  courseId: string;
  courseCode: string;
  courseTitle: string;
  title: string;
  instructions: string;
  acceptedTypes: AcceptedFileType[];
  maxFileSizeBytes: number;
  deadlineAt: string; // ISO-8601 UTC
  timezone: string; // e.g., 'Asia/Kolkata'
  latePolicy: LatePolicy;
  createdAt: string;
  updatedAt: string;
}

export interface SimilarityMatchSource {
  id: string;
  sourceType: 'previous_submission' | 'public_repository';
  sourceLabel: string;
  sourceDetail: string;
  sourceUrl?: string;
  matchedFile: string;
  similarityPercent: number;
  matchedExcerpt: string;
}

export interface SimilarityReport {
  id: string;
  submissionVersionId: string;
  status: SimilarityStatus;
  overallScorePercent: number;
  peerScorePercent: number;
  publicRepoScorePercent: number;
  filesAnalyzed: number;
  matchedSources: SimilarityMatchSource[];
  startedAt: string | null;
  completedAt: string | null;
  errorMessage?: string | null;
}

export interface ReviewDecision {
  id: string;
  submissionId: string;
  submissionVersionId: string;
  versionNumber: number;
  reviewerId: string;
  reviewerName: string;
  decision: ReviewDecisionType;
  grade?: string | null;
  feedback: string;
  publishedAt: string; // ISO-8601 UTC
}

export interface ZipEntrySummary {
  path: string;
  sizeBytes: number;
  isText: boolean;
}

export interface SubmissionVersion {
  id: string;
  submissionId: string;
  assignmentId: string;
  studentId: string;
  versionNumber: number;
  idempotencyKey: string;
  originalFilename: string;
  mimeType: string;
  fileExt: AcceptedFileType;
  fileSizeBytes: number;
  sha256Checksum: string;
  submittedAt: string; // ISO-8601 UTC
  isLate: boolean;
  receiptCode: string;
  archiveEntries?: ZipEntrySummary[];
  previewTextExcerpt?: string;
  decisions: ReviewDecision[];
  similarityReport?: SimilarityReport | null;
}

export interface SubmissionRecord {
  id: string;
  assignmentId: string;
  courseId: string;
  courseCode: string;
  assignmentTitle: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  latestVersionNumber: number;
  status: SubmissionStatus;
  updatedAt: string;
  versions: SubmissionVersion[];
}

export interface StudentAssignmentItem {
  assignment: Assignment;
  submission: SubmissionRecord | null;
  status: SubmissionStatus;
  latestVersion: SubmissionVersion | null;
  latestFeedback: ReviewDecision | null;
}

export interface ReviewQueueItem {
  submissionId: string;
  assignmentId: string;
  courseId: string;
  courseCode: string;
  assignmentTitle: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  latestVersionId: string;
  latestVersionNumber: number;
  originalFilename: string;
  fileExt: AcceptedFileType;
  fileSizeBytes: number;
  submittedAt: string;
  deadlineAt: string;
  timezone: string;
  isLate: boolean;
  status: SubmissionStatus;
  latestGrade?: string | null;
  similarityReport: SimilarityReport | null;
}

export interface CollaboratorPresence {
  userId: string;
  fullName: string;
  initials: string;
  activity: 'viewing' | 'drafting';
  lastSeenAt: string;
  color: string;
}

export interface DraftSyncPayload {
  submissionVersionId: string;
  draftText: string;
  updatedByUserId: string;
  updatedByName: string;
  updatedAt: string;
}

export interface SignedFileResponse {
  url: string;
  filename: string;
  mimeType: string;
  expiresAt: string;
  mode: 'download' | 'preview';
}
