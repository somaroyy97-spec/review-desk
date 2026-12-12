import type {
  AcceptedFileType,
  Assignment,
  Course,
  LatePolicy,
  SubmissionStatus,
  UserProfile,
} from '../types/reviewDesk';

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC_PREFIXES = [
  [0x50, 0x4b, 0x03, 0x04], // PK..
  [0x50, 0x4b, 0x05, 0x06], // empty zip
  [0x50, 0x4b, 0x07, 0x08], // spanned zip
];

export interface FileValidationInput {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  headerBytes?: Uint8Array;
  acceptedTypes: AcceptedFileType[];
  maxFileSizeBytes: number;
}

export interface FileValidationResult {
  valid: boolean;
  ext?: AcceptedFileType;
  error?: string;
}

export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? 'submission';
  const cleaned = base
    .replace(/[^\w.\-() ]+/g, '_')
    .replace(/\s+/g, '-')
    .replace(/^\.+/, '')
    .slice(0, 140);
  return cleaned || 'submission.pdf';
}

export function detectExtension(filename: string): AcceptedFileType | null {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.zip')) return 'zip';
  return null;
}

export function matchesMagicBytes(ext: AcceptedFileType, bytes?: Uint8Array): boolean {
  if (!bytes || bytes.length < 4) return true; // client pre-check before reading buffer
  if (ext === 'pdf') {
    if (bytes.length < PDF_MAGIC.length) return false;
    return PDF_MAGIC.every((b, idx) => bytes[idx] === b);
  }
  return ZIP_MAGIC_PREFIXES.some((prefix) =>
    prefix.every((b, idx) => bytes[idx] === b)
  );
}

export function validateSubmissionFile(input: FileValidationInput): FileValidationResult {
  const ext = detectExtension(input.filename);
  if (!ext) {
    return {
      valid: false,
      error: `Unsupported file type. Upload ${input.acceptedTypes.map((t) => `.${t.toUpperCase()}`).join(' or ')}.`,
    };
  }

  if (!input.acceptedTypes.includes(ext)) {
    return {
      valid: false,
      error: `This assignment accepts ${input.acceptedTypes.map((t) => `.${t.toUpperCase()}`).join(' or ')} only.`,
    };
  }

  if (input.sizeBytes <= 0) {
    return { valid: false, error: 'Selected file is empty (0 bytes).' };
  }

  if (input.sizeBytes > input.maxFileSizeBytes) {
    return {
      valid: false,
      error: `File exceeds the ${formatBytes(input.maxFileSizeBytes)} limit (${formatBytes(input.sizeBytes)} selected).`,
    };
  }

  const allowedMimes =
    ext === 'pdf'
      ? ['application/pdf', 'application/octet-stream', '']
      : ['application/zip', 'application/x-zip-compressed', 'multipart/x-zip', 'application/octet-stream', ''];

  if (input.mimeType && !allowedMimes.includes(input.mimeType.toLowerCase())) {
    return {
      valid: false,
      error: `File MIME type (${input.mimeType}) does not match .${ext.toUpperCase()}.`,
    };
  }

  if (input.headerBytes && !matchesMagicBytes(ext, input.headerBytes)) {
    return {
      valid: false,
      error: `File contents do not appear to be a valid .${ext.toUpperCase()} document.`,
    };
  }

  return { valid: true, ext };
}

export function evaluateDeadline(
  nowIso: string,
  deadlineIso: string,
  latePolicy: LatePolicy
): { allowed: boolean; isLate: boolean; reason?: string } {
  const nowMs = Date.parse(nowIso);
  const deadlineMs = Date.parse(deadlineIso);
  if (Number.isNaN(nowMs) || Number.isNaN(deadlineMs)) {
    return { allowed: true, isLate: false };
  }
  const isLate = nowMs > deadlineMs;
  if (isLate && latePolicy === 'block_late') {
    return {
      allowed: false,
      isLate: true,
      reason: 'The submission deadline has passed and this assignment does not accept late uploads.',
    };
  }
  return { allowed: true, isLate };
}

export function allocateNextVersionNumber(
  existingVersions: Array<{ versionNumber: number; idempotencyKey: string }>,
  idempotencyKey: string
): { isDuplicate: boolean; versionNumber: number } {
  const existing = existingVersions.find((v) => v.idempotencyKey === idempotencyKey);
  if (existing) {
    return { isDuplicate: true, versionNumber: existing.versionNumber };
  }
  const highest = existingVersions.reduce((max, v) => Math.max(max, v.versionNumber), 0);
  return { isDuplicate: false, versionNumber: highest + 1 };
}

export function checkStaleVersionReview(
  targetVersionNumber: number,
  latestVersionNumber: number
): { isStale: boolean; message?: string } {
  if (targetVersionNumber < latestVersionNumber) {
    return {
      isStale: true,
      message: `Version ${latestVersionNumber} was submitted while you were reviewing Version ${targetVersionNumber}. Open Version ${latestVersionNumber} before changing the submission status.`,
    };
  }
  return { isStale: false };
}

export function validateReviewDecision(
  decision: 'reviewed' | 'revision_requested',
  feedback: string
): { valid: boolean; error?: string } {
  const trimmed = feedback.trim();
  if (decision === 'revision_requested' && trimmed.length < 10) {
    return {
      valid: false,
      error: 'Please provide actionable revision feedback (at least 10 characters) before requesting a revision.',
    };
  }
  return { valid: true };
}

export function canUserAccessSubmission(params: {
  actor: UserProfile;
  submissionStudentId: string;
  assignmentCourseId: string;
}): boolean {
  const { actor, submissionStudentId, assignmentCourseId } = params;
  if (!actor.courseIds.includes(assignmentCourseId)) {
    return false;
  }
  if (actor.role === 'reviewer') {
    return true;
  }
  return actor.id === submissionStudentId;
}

export function canUserManageAssignment(actor: UserProfile, courseId: string): boolean {
  return actor.role === 'reviewer' && actor.courseIds.includes(courseId);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function formatDateTimeWithZone(
  isoUtc: string,
  timeZone: string = DEFAULT_TIMEZONE
): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return isoUtc;

  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);

  const tzLabel = timeZone === 'Asia/Kolkata' ? 'IST' : timeZone;
  return `${formatted} ${tzLabel}`;
}

export function getStatusLabel(status: SubmissionStatus): string {
  switch (status) {
    case 'not_submitted':
      return 'Action needed';
    case 'submitted':
      return 'Submitted';
    case 'revision_requested':
      return 'Revision requested';
    case 'reviewed':
      return 'Reviewed';
  }
}

export function isActionNeededForStudent(status: SubmissionStatus): boolean {
  return status === 'not_submitted' || status === 'revision_requested';
}

export function validateAssignmentPayload(payload: {
  title: string;
  instructions: string;
  deadlineAt: string;
  acceptedTypes: AcceptedFileType[];
  maxFileSizeBytes: number;
  courseId?: string;
  courses?: Course[];
}): { valid: boolean; error?: string } {
  if (!payload.title.trim() || payload.title.trim().length < 4) {
    return { valid: false, error: 'Assignment title must be at least 4 characters.' };
  }
  if (!payload.instructions.trim() || payload.instructions.trim().length < 15) {
    return { valid: false, error: 'Instructions must be at least 15 characters.' };
  }
  if (!payload.acceptedTypes || payload.acceptedTypes.length === 0) {
    return { valid: false, error: 'Select at least one accepted file type (PDF or ZIP).' };
  }
  if (!Number.isFinite(payload.maxFileSizeBytes) || payload.maxFileSizeBytes < 1024 * 1024 || payload.maxFileSizeBytes > 100 * 1024 * 1024) {
    return { valid: false, error: 'Maximum file size must be between 1 MB and 100 MB.' };
  }
  if (Number.isNaN(Date.parse(payload.deadlineAt))) {
    return { valid: false, error: 'Provide a valid deadline date and time.' };
  }
  return { valid: true };
}

export function formatAcceptedTypes(types: AcceptedFileType[]): string {
  return types.map((t) => `.${t.toUpperCase()}`).join(' or ');
}

export function getAssignmentNextVersion(latestVersionNumber: number): number {
  return Math.max(0, latestVersionNumber) + 1;
}

export type AssignmentFilter = 'all' | 'action_needed' | 'submitted' | 'reviewed';

export function matchesStudentAssignmentFilter(
  status: SubmissionStatus,
  filter: AssignmentFilter
): boolean {
  if (filter === 'all') return true;
  if (filter === 'action_needed') return isActionNeededForStudent(status);
  if (filter === 'submitted') return status === 'submitted';
  return status === 'reviewed';
}

export function computeAssignmentSummary(assignments: Array<{ assignment: Assignment; status: SubmissionStatus }>) {
  return {
    total: assignments.length,
    actionNeeded: assignments.filter((a) => isActionNeededForStudent(a.status)).length,
    submitted: assignments.filter((a) => a.status === 'submitted').length,
    reviewed: assignments.filter((a) => a.status === 'reviewed').length,
  };
}
