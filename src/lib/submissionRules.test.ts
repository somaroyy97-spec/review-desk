import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateNextVersionNumber,
  canUserAccessSubmission,
  checkStaleVersionReview,
  evaluateDeadline,
  formatDateTimeWithZone,
  validateReviewDecision,
  validateSubmissionFile,
} from './submissionRules';
import type { UserProfile } from '../types/reviewDesk';

const PDF_HEADER = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
const ZIP_HEADER = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const BAD_HEADER = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]);

test('validates PDF and ZIP file types, sizes, and magic bytes', () => {
  const validPdf = validateSubmissionFile({
    filename: 'aarav-lab04-v1.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1024 * 500,
    headerBytes: PDF_HEADER,
    acceptedTypes: ['pdf', 'zip'],
    maxFileSizeBytes: 15 * 1024 * 1024,
  });
  assert.equal(validPdf.valid, true);
  assert.equal(validPdf.ext, 'pdf');

  const spoofedPdf = validateSubmissionFile({
    filename: 'fake.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1024,
    headerBytes: BAD_HEADER,
    acceptedTypes: ['pdf'],
    maxFileSizeBytes: 15 * 1024 * 1024,
  });
  assert.equal(spoofedPdf.valid, false);

  const oversizedZip = validateSubmissionFile({
    filename: 'bundle.zip',
    mimeType: 'application/zip',
    sizeBytes: 25 * 1024 * 1024,
    headerBytes: ZIP_HEADER,
    acceptedTypes: ['zip'],
    maxFileSizeBytes: 15 * 1024 * 1024,
  });
  assert.equal(oversizedZip.valid, false);

  const disallowedExt = validateSubmissionFile({
    filename: 'notes.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sizeBytes: 5000,
    acceptedTypes: ['pdf', 'zip'],
    maxFileSizeBytes: 15 * 1024 * 1024,
  });
  assert.equal(disallowedExt.valid, false);
});

test('enforces deadline and late-submission policies', () => {
  const onTime = evaluateDeadline('2026-12-18T10:00:00Z', '2026-12-18T18:29:00Z', 'block_late');
  assert.equal(onTime.allowed, true);
  assert.equal(onTime.isLate, false);

  const lateAllowed = evaluateDeadline('2026-12-19T01:00:00Z', '2026-12-18T18:29:00Z', 'allow_late');
  assert.equal(lateAllowed.allowed, true);
  assert.equal(lateAllowed.isLate, true);

  const lateBlocked = evaluateDeadline('2026-12-19T01:00:00Z', '2026-12-18T18:29:00Z', 'block_late');
  assert.equal(lateBlocked.allowed, false);
  assert.equal(lateBlocked.isLate, true);
});

test('allocates monotonic versions and handles idempotent retries safely', () => {
  const versions = [
    { versionNumber: 1, idempotencyKey: 'idem-v1' },
  ];
  const retryV1 = allocateNextVersionNumber(versions, 'idem-v1');
  assert.equal(retryV1.isDuplicate, true);
  assert.equal(retryV1.versionNumber, 1);

  const nextV2 = allocateNextVersionNumber(versions, 'idem-v2');
  assert.equal(nextV2.isDuplicate, false);
  assert.equal(nextV2.versionNumber, 2);
});

test('blocks stale review actions when a newer version exists and requires feedback for revision', () => {
  const stale = checkStaleVersionReview(1, 2);
  assert.equal(stale.isStale, true);

  const fresh = checkStaleVersionReview(2, 2);
  assert.equal(fresh.isStale, false);

  assert.equal(validateReviewDecision('revision_requested', '   ').valid, false);
  assert.equal(validateReviewDecision('revision_requested', 'Add keyboard focus restoration to the modal.').valid, true);
  assert.equal(validateReviewDecision('reviewed', '').valid, true);
});

test('enforces student and cross-course reviewer access isolation', () => {
  const student1: UserProfile = {
    id: 'student-aarav',
    email: 'aarav.sharma@student.edu',
    fullName: 'Aarav Sharma',
    initials: 'AS',
    role: 'student',
    courseIds: ['course-cs304'],
  };
  const student2: UserProfile = {
    id: 'student-diya',
    email: 'diya.sen@student.edu',
    fullName: 'Diya Sen',
    initials: 'DS',
    role: 'student',
    courseIds: ['course-cs304'],
  };
  const reviewerOtherCourse: UserProfile = {
    id: 'rev-other',
    email: 'other@reviewdesk.edu',
    fullName: 'Prof. Vikram Patel',
    initials: 'VP',
    role: 'reviewer',
    courseIds: ['course-cs410'],
  };
  const reviewerAssigned: UserProfile = {
    id: 'rev-ananya',
    email: 'ananya.mehta@reviewdesk.edu',
    fullName: 'Prof. Ananya Mehta',
    initials: 'AM',
    role: 'reviewer',
    courseIds: ['course-cs304'],
  };

  assert.equal(canUserAccessSubmission({ actor: student1, submissionStudentId: student1.id, assignmentCourseId: 'course-cs304' }), true);
  assert.equal(canUserAccessSubmission({ actor: student2, submissionStudentId: student1.id, assignmentCourseId: 'course-cs304' }), false);
  assert.equal(canUserAccessSubmission({ actor: reviewerOtherCourse, submissionStudentId: student1.id, assignmentCourseId: 'course-cs304' }), false);
  assert.equal(canUserAccessSubmission({ actor: reviewerAssigned, submissionStudentId: student1.id, assignmentCourseId: 'course-cs304' }), true);
});

test('formats UTC timestamps explicitly in Asia/Kolkata IST', () => {
  const formatted = formatDateTimeWithZone('2026-12-12T08:50:00Z', 'Asia/Kolkata');
  assert.ok(formatted.includes('14:20'), `Expected 14:20 IST, got ${formatted}`);
  assert.ok(formatted.includes('IST'), `Expected IST label, got ${formatted}`);
});
