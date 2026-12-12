import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInstructorCsvReport,
  buildInstructorCsvRows,
  INSTRUCTOR_CSV_HEADERS,
  normalizeGradeInput,
  sanitizeCsvCell,
} from './csvExport';
import type { SubmissionRecord } from '../types/reviewDesk';

test('normalizes valid grades and rejects overly long inputs', () => {
  assert.deepEqual(normalizeGradeInput('  94/100 (A)  '), { valid: true, value: '94/100 (A)' });
  assert.deepEqual(normalizeGradeInput('   '), { valid: true, value: null });
  assert.deepEqual(normalizeGradeInput(undefined), { valid: true, value: null });
  const tooLong = normalizeGradeInput('A'.repeat(40));
  assert.equal(tooLong.valid, false);
  assert.ok(tooLong.error);
});

test('neutralizes spreadsheet formula injection and applies RFC 4180 quoting', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(sanitizeCsvCell('+2+5'), `'+2+5`);
  assert.equal(sanitizeCsvCell('  @SUM(A1:A2)'), `'  @SUM(A1:A2)`);
  assert.equal(sanitizeCsvCell('-cmd|"/C calc"!A0'), `"' -cmd|""/C calc""!A0"`.replace("' -", "'-"));
  assert.equal(sanitizeCsvCell('-5'), '-5'); // legitimate negative numbers remain numeric
  assert.equal(sanitizeCsvCell('Good work, clean layout\nLine 2'), '"Good work, clean layout\nLine 2"');
  assert.equal(sanitizeCsvCell('94/100'), '94/100');
});

test('builds complete multi-version instructor CSV report with BOM, grades, and feedback', () => {
  const sampleSubmissions: SubmissionRecord[] = [
    {
      id: 'sub-1',
      assignmentId: 'asgn-1',
      courseId: 'course-1',
      courseCode: 'CS-304',
      assignmentTitle: 'Lab 04: Responsive Portfolio',
      studentId: 'stu-1',
      studentName: 'Aarav Sharma',
      studentEmail: 'aarav@student.edu',
      latestVersionNumber: 2,
      status: 'reviewed',
      updatedAt: '2026-12-12T10:00:00Z',
      versions: [
        {
          id: 'v1',
          submissionId: 'sub-1',
          assignmentId: 'asgn-1',
          studentId: 'stu-1',
          versionNumber: 1,
          idempotencyKey: 'k1',
          originalFilename: 'aarav-v1.pdf',
          mimeType: 'application/pdf',
          fileExt: 'pdf',
          fileSizeBytes: 1200,
          sha256Checksum: 'abc',
          submittedAt: '2026-12-12T08:00:00Z',
          isLate: false,
          receiptCode: 'RD-001-V1',
          decisions: [
            {
              id: 'd1',
              submissionId: 'sub-1',
              submissionVersionId: 'v1',
              versionNumber: 1,
              reviewerId: 'rev-1',
              reviewerName: 'Prof. Ananya Mehta',
              decision: 'revision_requested',
              grade: '72/100',
              feedback: 'Add mobile focus restoration, then resubmit.',
              publishedAt: '2026-12-12T08:30:00Z',
            },
          ],
          similarityReport: {
            id: 'sim-1',
            submissionVersionId: 'v1',
            status: 'completed',
            overallScorePercent: 12,
            peerScorePercent: 4,
            publicRepoScorePercent: 12,
            filesAnalyzed: 1,
            matchedSources: [],
            startedAt: '2026-12-12T08:00:01Z',
            completedAt: '2026-12-12T08:00:02Z',
          },
        },
        {
          id: 'v2',
          submissionId: 'sub-1',
          assignmentId: 'asgn-1',
          studentId: 'stu-1',
          versionNumber: 2,
          idempotencyKey: 'k2',
          originalFilename: 'aarav-v2.pdf',
          mimeType: 'application/pdf',
          fileExt: 'pdf',
          fileSizeBytes: 1400,
          sha256Checksum: 'def',
          submittedAt: '2026-12-12T09:00:00Z',
          isLate: false,
          receiptCode: 'RD-001-V2',
          decisions: [
            {
              id: 'd2',
              submissionId: 'sub-1',
              submissionVersionId: 'v2',
              versionNumber: 2,
              reviewerId: 'rev-1',
              reviewerName: 'Prof. Ananya Mehta',
              decision: 'reviewed',
              grade: '96/100 (A+)',
              feedback: 'All accessibility checks pass.',
              publishedAt: '2026-12-12T09:30:00Z',
            },
          ],
          similarityReport: null,
        },
      ],
    },
  ];

  const rows = buildInstructorCsvRows(sampleSubmissions);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].grade, '72/100');
  assert.equal(rows[1].grade, '96/100 (A+)');

  const csv = buildInstructorCsvReport(rows);
  assert.ok(csv.startsWith('\uFEFF' + INSTRUCTOR_CSV_HEADERS.join(',')));
  assert.ok(csv.includes('96/100 (A+)'));
  assert.ok(csv.includes('"Add mobile focus restoration, then resubmit."'));
  assert.ok(csv.includes('12%'));
});
