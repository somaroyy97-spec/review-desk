import { DEFAULT_TIMEZONE, formatDateTimeWithZone } from './submissionRules.js';
import type { SubmissionRecord } from '../types/reviewDesk';

export const MAX_GRADE_LENGTH = 32;

export interface GradeValidationResult {
  valid: boolean;
  value: string | null;
  error?: string;
}

/**
 * Validates and normalizes an optional instructor grade / score (e.g. "94/100", "A+", "Pass").
 */
export function normalizeGradeInput(raw?: string | null): GradeValidationResult {
  if (raw === undefined || raw === null) {
    return { valid: true, value: null };
  }
  const cleaned = String(raw).replace(/[\r\n\t]+/g, ' ').trim();
  if (!cleaned) {
    return { valid: true, value: null };
  }
  if (cleaned.length > MAX_GRADE_LENGTH) {
    return {
      valid: false,
      value: null,
      error: `Grade must be ${MAX_GRADE_LENGTH} characters or fewer.`,
    };
  }
  return { valid: true, value: cleaned };
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and formats a single RFC 4180 CSV cell.
 * Any non-numeric text whose first non-whitespace character starts with =, +, -, or @ (or starts
 * with control characters \t or \r) is prefixed with a single quote before CSV quoting.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);

  // Guard against spreadsheet formula execution when opened in Excel / Google Sheets
  const trimmedLeading = text.replace(/^[ ]+/, '');
  const startsWithDangerousPrefix =
    /^[\t\r]/.test(text) ||
    /^[=+@]/.test(trimmedLeading) ||
    (/^-/.test(trimmedLeading) && !/^-\d+(\.\d+)?$/.test(trimmedLeading));

  if (startsWithDangerousPrefix) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export interface InstructorCsvRow {
  courseCode: string;
  assignmentTitle: string;
  studentName: string;
  studentEmail: string;
  versionNumber: number;
  originalFilename: string;
  submittedAtIst: string;
  timeliness: string;
  receiptCode: string;
  submissionStatus: string;
  similarityPercent: string;
  reviewDecision: string;
  grade: string;
  reviewerName: string;
  reviewedAtIst: string;
  reviewFeedback: string;
}

export const INSTRUCTOR_CSV_HEADERS = [
  'Course Code',
  'Assignment',
  'Student Name',
  'Student Email',
  'Version',
  'Filename',
  'Submitted At (IST)',
  'Timeliness',
  'Receipt Code',
  'Submission Status',
  'Similarity %',
  'Review Decision',
  'Grade',
  'Reviewer',
  'Reviewed At (IST)',
  'Review Feedback',
] as const;

function humanizeStatus(status: string): string {
  switch (status) {
    case 'reviewed':
      return 'Reviewed';
    case 'revision_requested':
      return 'Revision requested';
    case 'submitted':
      return 'Submitted';
    default:
      return status;
  }
}

/**
 * Flattens course submissions into instructor report rows:
 * - Every published review decision gets its own complete row (preserving all version feedback & grades).
 * - Versions with no published review yet emit a single unreviewed row so the report doubles as a complete gradebook.
 */
export function buildInstructorCsvRows(
  submissions: SubmissionRecord[],
  assignmentTimezones: Record<string, string> = {}
): InstructorCsvRow[] {
  const rows: InstructorCsvRow[] = [];

  const sortedSubmissions = [...submissions].sort((a, b) => {
    const courseCmp = a.courseCode.localeCompare(b.courseCode);
    if (courseCmp !== 0) return courseCmp;
    const asgnCmp = a.assignmentTitle.localeCompare(b.assignmentTitle);
    if (asgnCmp !== 0) return asgnCmp;
    return a.studentName.localeCompare(b.studentName);
  });

  for (const sub of sortedSubmissions) {
    const tz = assignmentTimezones[sub.assignmentId] ?? DEFAULT_TIMEZONE;
    const versions = [...sub.versions].sort((a, b) => a.versionNumber - b.versionNumber);

    for (const ver of versions) {
      const simText =
        ver.similarityReport && ver.similarityReport.status === 'completed'
          ? `${ver.similarityReport.overallScorePercent}%`
          : ver.similarityReport
            ? ver.similarityReport.status
            : 'N/A';

      const base = {
        courseCode: sub.courseCode,
        assignmentTitle: sub.assignmentTitle,
        studentName: sub.studentName,
        studentEmail: sub.studentEmail,
        versionNumber: ver.versionNumber,
        originalFilename: ver.originalFilename,
        submittedAtIst: formatDateTimeWithZone(ver.submittedAt, tz),
        timeliness: ver.isLate ? 'Late' : 'On time',
        receiptCode: ver.receiptCode,
        submissionStatus: humanizeStatus(sub.status),
        similarityPercent: simText,
      };

      if (ver.decisions.length === 0) {
        rows.push({
          ...base,
          reviewDecision: 'Pending review',
          grade: '',
          reviewerName: '',
          reviewedAtIst: '',
          reviewFeedback: '',
        });
      } else {
        for (const dec of ver.decisions) {
          rows.push({
            ...base,
            reviewDecision: humanizeStatus(dec.decision),
            grade: dec.grade ?? '',
            reviewerName: dec.reviewerName,
            reviewedAtIst: formatDateTimeWithZone(dec.publishedAt, tz),
            reviewFeedback: dec.feedback,
          });
        }
      }
    }
  }

  return rows;
}

/**
 * Generates an Excel-compatible UTF-8 (with BOM) RFC 4180 CSV string with formula injection protection.
 */
export function buildInstructorCsvReport(rows: InstructorCsvRow[]): string {
  const lines: string[] = [
    INSTRUCTOR_CSV_HEADERS.map((h) => sanitizeCsvCell(h)).join(','),
  ];

  for (const row of rows) {
    lines.push(
      [
        row.courseCode,
        row.assignmentTitle,
        row.studentName,
        row.studentEmail,
        `v${row.versionNumber}`,
        row.originalFilename,
        row.submittedAtIst,
        row.timeliness,
        row.receiptCode,
        row.submissionStatus,
        row.similarityPercent,
        row.reviewDecision,
        row.grade,
        row.reviewerName,
        row.reviewedAtIst,
        row.reviewFeedback,
      ]
        .map((cell) => sanitizeCsvCell(cell))
        .join(',')
    );
  }

  // UTF-8 BOM + CRLF line endings per RFC 4180 for seamless Excel & Google Sheets import
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
