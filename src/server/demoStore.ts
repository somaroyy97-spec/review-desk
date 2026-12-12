import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import {
  analyzeSubmissionSimilarity,
  extractTextFromPdfBuffer,
  inspectAndExtractZip,
  type ComparisonCorpusEntry,
  type TextDocumentChunk,
} from '../lib/similarity.js';
import {
  buildInstructorCsvReport,
  buildInstructorCsvRows,
  normalizeGradeInput,
} from '../lib/csvExport.js';
import {
  allocateNextVersionNumber,
  canUserAccessSubmission,
  canUserManageAssignment,
  checkStaleVersionReview,
  DEFAULT_TIMEZONE,
  evaluateDeadline,
  sanitizeFilename,
  validateAssignmentPayload,
  validateReviewDecision,
  validateSubmissionFile,
} from '../lib/submissionRules.js';
import type {
  AcceptedFileType,
  Assignment,
  Course,
  LatePolicy,
  ReviewDecision,
  ReviewDecisionType,
  ReviewQueueItem,
  SimilarityReport,
  StudentAssignmentItem,
  SubmissionRecord,
  SubmissionVersion,
  UserProfile,
} from '../types/reviewDesk';

// Generate a valid minimal real PDF file containing real readable text so browser PDF preview & downloads work natively
export function buildSamplePdfBuffer(title: string, lines: string[]): Buffer {
  const safe = (s: string) => s.replace(/[()\\]/g, (c) => `\\${c}`).replace(/[^\x20-\x7E]/g, ' ');
  const textCommands: string[] = [
    'BT',
    '/F1 16 Tf',
    '54 748 Td',
    `(${safe(title)}) Tj`,
    '/F1 10 Tf',
    '0 -22 Td',
    '(CS-304 Modern Web Development  |  Review Desk Verified Coursework) Tj',
    '0 -24 Td',
    '/F1 11 Tf',
  ];

  for (const line of lines) {
    textCommands.push(`(${safe(line)}) Tj`);
    textCommands.push('0 -17 Td');
  }
  textCommands.push('ET');
  const streamContent = textCommands.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

export interface StoredFileBlob {
  diskPath: string;
  originalFilename: string;
  mimeType: string;
  extractedDocs: TextDocumentChunk[];
}

export interface DraftRecord {
  submissionVersionId: string;
  reviewerId: string;
  draftText: string;
  updatedByName: string;
  updatedAt: string;
}

export class DemoStore {
  readonly storageDir: string;
  readonly courses: Course[];
  readonly users: UserProfile[];
  assignments: Assignment[];
  submissions: SubmissionRecord[];
  drafts: Map<string, DraftRecord>; // key = `${versionId}` (collaborative reviewer draft per version)
  files: Map<string, StoredFileBlob>; // key = versionId
  private listeners: Set<(event: DemoBroadcastEvent) => void>;

  constructor() {
    this.storageDir = path.join(os.tmpdir(), 'review-desk-demo-storage');
    fs.mkdirSync(this.storageDir, { recursive: true });
    this.listeners = new Set();
    this.drafts = new Map();
    this.files = new Map();

    this.courses = [
      {
        id: 'course-cs304',
        code: 'CS-304',
        title: 'Modern Web Development',
        term: 'Autumn 2026',
        timezone: DEFAULT_TIMEZONE,
      },
    ];

    this.users = [
      {
        id: 'demo-student-aarav',
        email: 'aarav.sharma@student.edu',
        fullName: 'Aarav Sharma',
        initials: 'AS',
        role: 'student',
        courseIds: ['course-cs304'],
      },
      {
        id: 'demo-student-diya',
        email: 'diya.sen@student.edu',
        fullName: 'Diya Sen',
        initials: 'DS',
        role: 'student',
        courseIds: ['course-cs304'],
      },
      {
        id: 'demo-reviewer-ananya',
        email: 'ananya.mehta@reviewdesk.edu',
        fullName: 'Prof. Ananya Mehta',
        initials: 'AM',
        role: 'reviewer',
        courseIds: ['course-cs304'],
      },
      {
        id: 'demo-reviewer-kabir',
        email: 'kabir.rao@reviewdesk.edu',
        fullName: 'Dr. Kabir Rao',
        initials: 'KR',
        role: 'reviewer',
        courseIds: ['course-cs304'],
      },
    ];

    this.assignments = [];
    this.submissions = [];
    this.seedInitialState();
  }

  subscribe(listener: (event: DemoBroadcastEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: DemoBroadcastEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  getUserById(userId: string): UserProfile | undefined {
    return this.users.find((u) => u.id === userId);
  }

  private writeDemoFile(versionId: string, filename: string, mimeType: string, buf: Buffer, docs: TextDocumentChunk[]): string {
    const safeName = sanitizeFilename(filename);
    const diskPath = path.resolve(this.storageDir, `${versionId}-${safeName}`);
    if (!diskPath.startsWith(this.storageDir + path.sep)) {
      throw new Error('Invalid storage path');
    }
    fs.writeFileSync(diskPath, buf);
    this.files.set(versionId, {
      diskPath,
      originalFilename: filename,
      mimeType,
      extractedDocs: docs,
    });
    return diskPath;
  }

  private seedInitialState(): void {
    this.assignments = [
      {
        id: 'asgn-lab04',
        courseId: 'course-cs304',
        courseCode: 'CS-304',
        courseTitle: 'Modern Web Development',
        title: 'Lab 04: Responsive Portfolio & REST Client',
        instructions:
          'Build a responsive web portfolio with semantic landmarks, keyboard-accessible navigation, and a live REST client panel that handles loading, empty, and retry states. Submit either an architecture walkthrough PDF with viewport screenshots or a zipped project bundle containing source code and README.',
        acceptedTypes: ['pdf', 'zip'],
        maxFileSizeBytes: 15 * 1024 * 1024,
        deadlineAt: '2026-12-18T18:29:00Z',
        timezone: DEFAULT_TIMEZONE,
        latePolicy: 'allow_late',
        createdAt: '2026-12-01T06:00:00Z',
        updatedAt: '2026-12-01T06:00:00Z',
      },
      {
        id: 'asgn-lab05',
        courseId: 'course-cs304',
        courseCode: 'CS-304',
        courseTitle: 'Modern Web Development',
        title: 'Lab 05: Accessible Form Engine & State Persistence',
        instructions:
          'Implement a multi-step intake form with explicit labels, accessible aria-live error summaries, Escape key dismissal for dialogs, and resilient local draft recovery. Submit your test report PDF or zipped TypeScript repository.',
        acceptedTypes: ['pdf', 'zip'],
        maxFileSizeBytes: 20 * 1024 * 1024,
        deadlineAt: '2026-12-22T18:29:00Z',
        timezone: DEFAULT_TIMEZONE,
        latePolicy: 'allow_late',
        createdAt: '2026-12-05T06:00:00Z',
        updatedAt: '2026-12-05T06:00:00Z',
      },
      {
        id: 'asgn-lab06',
        courseId: 'course-cs304',
        courseCode: 'CS-304',
        courseTitle: 'Modern Web Development',
        title: 'Lab 06: Express API & Request-Scoped Auth Middleware',
        instructions:
          'Design a REST API with bearer token verification, schema validation, idempotent write keys, and structured JSON error responses. Submit your zipped source code or signed API specification PDF before the strict cutoff.',
        acceptedTypes: ['pdf', 'zip'],
        maxFileSizeBytes: 25 * 1024 * 1024,
        deadlineAt: '2026-12-28T18:29:00Z',
        timezone: DEFAULT_TIMEZONE,
        latePolicy: 'block_late',
        createdAt: '2026-12-08T06:00:00Z',
        updatedAt: '2026-12-08T06:00:00Z',
      },
    ];

    // Artifact 1: Aarav Lab 04 v1 (PDF — Revision requested, matches landing workspace preview!)
    const aaravPdfLines = [
      'Student: Aarav Sharma (aarav.sharma@student.edu)',
      'Assignment: Lab 04 — Responsive Portfolio & REST Client (Version 1)',
      '',
      '1. Semantic Landmarks & Layout Grid',
      'Built a fluid CSS grid for project cards using repeat(auto-fit, minmax(280px, 1fr))',
      'with a top skip-link and landmark regions for header, nav, main, and footer.',
      '',
      '2. REST Client Architecture',
      'Implemented fetchWithRetry using AbortController cancellation on route change.',
      'Handled loading skeletons, empty-list states, and manual retry buttons.',
      '',
      '3. Pending Accessibility Fixes Noted for v2',
      'Mobile drawer currently misses focus restoration to the hamburger trigger button.',
      'Error banner needs role=alert and explicit keyboard tab order verification.',
    ];
    const aaravPdfBuf = buildSamplePdfBuffer('Lab 04 Architecture Walkthrough — Aarav Sharma', aaravPdfLines);
    const aaravV1Id = 'ver-aarav-lab04-v1';
    this.writeDemoFile(
      aaravV1Id,
      'aarav-lab04-v1.pdf',
      'application/pdf',
      aaravPdfBuf,
      [{ filename: 'aarav-lab04-v1.pdf', content: aaravPdfLines.join('\n') }]
    );

    // Artifact 2: Diya Lab 04 v1 (ZIP — Submitted, awaiting review, contains real unzipped files + slight public snippet match)
    const diyaZipU8 = zipSync({
      'diya-lab04/README.md': strToU8(
        '# Lab 04: Responsive Portfolio & REST Client\n\nAuthor: Diya Sen\nCourse: CS-304 Modern Web Development\n\nIncludes responsive grid, keyboard focus trap for modal details, and typed REST client with retry backoff.\n'
      ),
      'diya-lab04/src/styles/grid.css': strToU8(
        `.portfolio-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));\n  gap: 1.5rem;\n  max-width: 1200px;\n  margin: 0 auto;\n  padding: 1.5rem;\n}\n.card-surface { background: #ffffff; border: 1px solid #e2eae6; border-radius: 14px; }\n`
      ),
      'diya-lab04/src/lib/restClient.ts': strToU8(
        `export async function fetchWithRetry(url: string, options: RequestInit = {}, retries = 2) {\n  for (let attempt = 0; attempt <= retries; attempt++) {\n    try {\n      const response = await fetch(url, options);\n      if (!response.ok) {\n        throw new Error('Request failed with status ' + response.status);\n      }\n      return await response.json();\n    } catch (err) {\n      if (attempt === retries) throw err;\n      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));\n    }\n  }\n}\n`
      ),
      'diya-lab04/src/components/ProjectList.tsx': strToU8(
        `export function ProjectList({ items }: { items: Array<{ id: string; title: string }> }) {\n  if (items.length === 0) return '<p>No projects published yet.</p>';\n  return items.map((i) => i.title).join(', ');\n}\n`
      ),
    });
    const diyaZipBuf = Buffer.from(diyaZipU8);
    const diyaV1Id = 'ver-diya-lab04-v1';
    const diyaExtracted = inspectAndExtractZip(diyaZipU8);
    this.writeDemoFile(
      diyaV1Id,
      'diya-lab04-v1.zip',
      'application/zip',
      diyaZipBuf,
      diyaExtracted.documents
    );

    // Artifact 3: Diya Lab 05 v1 (PDF — Reviewed)
    const diyaLab05Lines = [
      'Student: Diya Sen (diya.sen@student.edu)',
      'Assignment: Lab 05 — Accessible Form Engine & State Persistence (Version 1)',
      '',
      '1. Multi-step Form State & Validation',
      'Implemented strict schema validation per step with aria-invalid and aria-describedby bindings.',
      'Draft state persists automatically on blur and restores cleanly after browser reload.',
      '',
      '2. Keyboard & Screen Reader Verification',
      'Tested Tab traversal, Shift+Tab reverse navigation, Escape dialog close, and 200% zoom.',
    ];
    const diyaLab05Buf = buildSamplePdfBuffer('Lab 05 Test Dossier — Diya Sen', diyaLab05Lines);
    const diyaLab05V1Id = 'ver-diya-lab05-v1';
    this.writeDemoFile(
      diyaLab05V1Id,
      'diya-lab05-v1.pdf',
      'application/pdf',
      diyaLab05Buf,
      [{ filename: 'diya-lab05-v1.pdf', content: diyaLab05Lines.join('\n') }]
    );

    // Compute real similarity reports for seeded versions
    const aaravSim = analyzeSubmissionSimilarity({
      documents: [{ filename: 'aarav-lab04-v1.pdf', content: aaravPdfLines.join('\n') }],
      studentId: 'demo-student-aarav',
      previousSubmissions: [],
    });

    const diyaSim = analyzeSubmissionSimilarity({
      documents: diyaExtracted.documents,
      studentId: 'demo-student-diya',
      previousSubmissions: [
        {
          id: aaravV1Id,
          sourceType: 'previous_submission',
          sourceLabel: 'Aarav Sharma (Lab 04 · v1)',
          sourceDetail: 'aarav-lab04-v1.pdf',
          studentId: 'demo-student-aarav',
          documents: [{ filename: 'aarav-lab04-v1.pdf', content: aaravPdfLines.join('\n') }],
        },
      ],
    });

    const diyaLab05Sim = analyzeSubmissionSimilarity({
      documents: [{ filename: 'diya-lab05-v1.pdf', content: diyaLab05Lines.join('\n') }],
      studentId: 'demo-student-diya',
      previousSubmissions: [],
    });

    this.submissions = [
      {
        id: 'sub-aarav-lab04',
        assignmentId: 'asgn-lab04',
        courseId: 'course-cs304',
        courseCode: 'CS-304',
        assignmentTitle: 'Lab 04: Responsive Portfolio & REST Client',
        studentId: 'demo-student-aarav',
        studentName: 'Aarav Sharma',
        studentEmail: 'aarav.sharma@student.edu',
        latestVersionNumber: 1,
        status: 'revision_requested',
        updatedAt: '2026-12-12T09:15:00Z',
        versions: [
          {
            id: aaravV1Id,
            submissionId: 'sub-aarav-lab04',
            assignmentId: 'asgn-lab04',
            studentId: 'demo-student-aarav',
            versionNumber: 1,
            idempotencyKey: 'seed-aarav-lab04-v1',
            originalFilename: 'aarav-lab04-v1.pdf',
            mimeType: 'application/pdf',
            fileExt: 'pdf',
            fileSizeBytes: aaravPdfBuf.length,
            sha256Checksum: crypto.createHash('sha256').update(aaravPdfBuf).digest('hex'),
            submittedAt: '2026-12-12T08:50:00Z', // 14:20 IST
            isLate: false,
            receiptCode: 'RD-4A91F2C0-V1',
            previewTextExcerpt: aaravPdfLines.join('\n'),
            decisions: [
              {
                id: 'dec-aarav-lab04-v1',
                submissionId: 'sub-aarav-lab04',
                submissionVersionId: aaravV1Id,
                versionNumber: 1,
                reviewerId: 'demo-reviewer-ananya',
                reviewerName: 'Prof. Ananya Mehta',
                decision: 'revision_requested',
                feedback:
                  'Solid responsive grid and REST retry logic. Before sign-off, restore keyboard focus to the menu button when closing the mobile drawer and add a visible retry alert when the API request fails offline. Upload v2 once verified.',
                publishedAt: '2026-12-12T09:15:00Z', // 14:45 IST
              },
            ],
            similarityReport: {
              id: 'sim-aarav-lab04-v1',
              submissionVersionId: aaravV1Id,
              status: 'completed',
              overallScorePercent: aaravSim.overallScorePercent,
              peerScorePercent: aaravSim.peerScorePercent,
              publicRepoScorePercent: aaravSim.publicRepoScorePercent,
              filesAnalyzed: aaravSim.filesAnalyzed,
              matchedSources: aaravSim.matchedSources,
              startedAt: '2026-12-12T08:50:02Z',
              completedAt: '2026-12-12T08:50:04Z',
              errorMessage: null,
            },
          },
        ],
      },
      {
        id: 'sub-diya-lab04',
        assignmentId: 'asgn-lab04',
        courseId: 'course-cs304',
        courseCode: 'CS-304',
        assignmentTitle: 'Lab 04: Responsive Portfolio & REST Client',
        studentId: 'demo-student-diya',
        studentName: 'Diya Sen',
        studentEmail: 'diya.sen@student.edu',
        latestVersionNumber: 1,
        status: 'submitted',
        updatedAt: '2026-12-12T09:05:00Z',
        versions: [
          {
            id: diyaV1Id,
            submissionId: 'sub-diya-lab04',
            assignmentId: 'asgn-lab04',
            studentId: 'demo-student-diya',
            versionNumber: 1,
            idempotencyKey: 'seed-diya-lab04-v1',
            originalFilename: 'diya-lab04-v1.zip',
            mimeType: 'application/zip',
            fileExt: 'zip',
            fileSizeBytes: diyaZipBuf.length,
            sha256Checksum: crypto.createHash('sha256').update(diyaZipBuf).digest('hex'),
            submittedAt: '2026-12-12T09:05:00Z', // 14:35 IST
            isLate: false,
            receiptCode: 'RD-8C31E9B4-V1',
            archiveEntries: diyaExtracted.entries,
            previewTextExcerpt: diyaExtracted.documents.map((d) => `--- ${d.filename} ---\n${d.content}`).join('\n\n'),
            decisions: [],
            similarityReport: {
              id: 'sim-diya-lab04-v1',
              submissionVersionId: diyaV1Id,
              status: 'completed',
              overallScorePercent: diyaSim.overallScorePercent,
              peerScorePercent: diyaSim.peerScorePercent,
              publicRepoScorePercent: diyaSim.publicRepoScorePercent,
              filesAnalyzed: diyaSim.filesAnalyzed,
              matchedSources: diyaSim.matchedSources,
              startedAt: '2026-12-12T09:05:01Z',
              completedAt: '2026-12-12T09:05:03Z',
              errorMessage: null,
            },
          },
        ],
      },
      {
        id: 'sub-diya-lab05',
        assignmentId: 'asgn-lab05',
        courseId: 'course-cs304',
        courseCode: 'CS-304',
        assignmentTitle: 'Lab 05: Accessible Form Engine & State Persistence',
        studentId: 'demo-student-diya',
        studentName: 'Diya Sen',
        studentEmail: 'diya.sen@student.edu',
        latestVersionNumber: 1,
        status: 'reviewed',
        updatedAt: '2026-12-11T12:30:00Z',
        versions: [
          {
            id: diyaLab05V1Id,
            submissionId: 'sub-diya-lab05',
            assignmentId: 'asgn-lab05',
            studentId: 'demo-student-diya',
            versionNumber: 1,
            idempotencyKey: 'seed-diya-lab05-v1',
            originalFilename: 'diya-lab05-v1.pdf',
            mimeType: 'application/pdf',
            fileExt: 'pdf',
            fileSizeBytes: diyaLab05Buf.length,
            sha256Checksum: crypto.createHash('sha256').update(diyaLab05Buf).digest('hex'),
            submittedAt: '2026-12-11T11:40:00Z',
            isLate: false,
            receiptCode: 'RD-2B74D1E9-V1',
            previewTextExcerpt: diyaLab05Lines.join('\n'),
            decisions: [
              {
                id: 'dec-diya-lab05-v1',
                submissionId: 'sub-diya-lab05',
                submissionVersionId: diyaLab05V1Id,
                versionNumber: 1,
                reviewerId: 'demo-reviewer-ananya',
                reviewerName: 'Prof. Ananya Mehta',
                decision: 'reviewed',
                grade: '96/100 (A+)',
                feedback:
                  'Clean aria-describedby bindings and dependable local draft persistence across reloads. Ready for final credit.',
                publishedAt: '2026-12-11T12:30:00Z',
              },
            ],
            similarityReport: {
              id: 'sim-diya-lab05-v1',
              submissionVersionId: diyaLab05V1Id,
              status: 'completed',
              overallScorePercent: diyaLab05Sim.overallScorePercent,
              peerScorePercent: diyaLab05Sim.peerScorePercent,
              publicRepoScorePercent: diyaLab05Sim.publicRepoScorePercent,
              filesAnalyzed: diyaLab05Sim.filesAnalyzed,
              matchedSources: diyaLab05Sim.matchedSources,
              startedAt: '2026-12-11T11:40:02Z',
              completedAt: '2026-12-11T11:40:03Z',
              errorMessage: null,
            },
          },
        ],
      },
    ];

    this.drafts.set(diyaV1Id, {
      submissionVersionId: diyaV1Id,
      reviewerId: 'demo-reviewer-ananya',
      draftText:
        'Checked the ZIP bundle structure and grid CSS. Note the retry utility mirrors vercel/next-learn closely—confirm attribution in README before marking reviewed.',
      updatedByName: 'Prof. Ananya Mehta',
      updatedAt: '2026-12-12T09:20:00Z',
    });
  }

  getLandingPreviewData(): StudentAssignmentItem {
    const assignment = this.assignments[0];
    const submission = this.submissions.find((s) => s.id === 'sub-aarav-lab04') ?? null;
    const latestVersion = submission ? submission.versions[submission.versions.length - 1] : null;
    const latestFeedback =
      latestVersion && latestVersion.decisions.length > 0
        ? latestVersion.decisions[latestVersion.decisions.length - 1]
        : null;
    return {
      assignment,
      submission: submission ? this.stripReviewerPrivateFields(submission) : null,
      status: submission ? submission.status : 'not_submitted',
      latestVersion: latestVersion ? { ...latestVersion, similarityReport: undefined } : null,
      latestFeedback,
    };
  }

  private stripReviewerPrivateFields(sub: SubmissionRecord): SubmissionRecord {
    return {
      ...sub,
      versions: sub.versions.map((v) => ({
        ...v,
        similarityReport: undefined,
      })),
    };
  }

  getStudentAssignments(actor: UserProfile): StudentAssignmentItem[] {
    return this.assignments
      .filter((a) => actor.courseIds.includes(a.courseId))
      .map((assignment) => {
        const sub =
          this.submissions.find(
            (s) => s.assignmentId === assignment.id && s.studentId === actor.id
          ) ?? null;
        const cleanSub = sub ? this.stripReviewerPrivateFields(sub) : null;
        const latestVersion =
          cleanSub && cleanSub.versions.length > 0
            ? cleanSub.versions[cleanSub.versions.length - 1]
            : null;
        const allDecisions = cleanSub
          ? cleanSub.versions.flatMap((v) => v.decisions)
          : [];
        const latestFeedback =
          allDecisions.length > 0 ? allDecisions[allDecisions.length - 1] : null;
        return {
          assignment,
          submission: cleanSub,
          status: cleanSub ? cleanSub.status : 'not_submitted',
          latestVersion,
          latestFeedback,
        };
      });
  }

  getReviewerAssignments(actor: UserProfile): Assignment[] {
    return this.assignments.filter((a) => actor.courseIds.includes(a.courseId));
  }

  getReviewQueue(actor: UserProfile): ReviewQueueItem[] {
    if (actor.role !== 'reviewer') return [];
    const items: ReviewQueueItem[] = [];
    for (const sub of this.submissions) {
      if (!actor.courseIds.includes(sub.courseId)) continue;
      if (sub.versions.length === 0) continue;
      const assignment = this.assignments.find((a) => a.id === sub.assignmentId);
      if (!assignment) continue;
      const latest = sub.versions[sub.versions.length - 1];
      const allDecisions = sub.versions.flatMap((v) => v.decisions);
      const latestDecisionWithGrade = [...allDecisions]
        .reverse()
        .find((d) => Boolean(d.grade && d.grade.trim().length > 0));
      items.push({
        submissionId: sub.id,
        assignmentId: sub.assignmentId,
        courseId: sub.courseId,
        courseCode: sub.courseCode,
        assignmentTitle: assignment.title,
        studentId: sub.studentId,
        studentName: sub.studentName,
        studentEmail: sub.studentEmail,
        latestVersionId: latest.id,
        latestVersionNumber: latest.versionNumber,
        originalFilename: latest.originalFilename,
        fileExt: latest.fileExt,
        fileSizeBytes: latest.fileSizeBytes,
        submittedAt: latest.submittedAt,
        deadlineAt: assignment.deadlineAt,
        timezone: assignment.timezone,
        isLate: latest.isLate,
        status: sub.status,
        latestGrade: latestDecisionWithGrade?.grade ?? null,
        similarityReport: latest.similarityReport ?? null,
      });
    }
    return items.sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
  }

  getSubmissionDetail(actor: UserProfile, submissionId: string): {
    assignment: Assignment;
    submission: SubmissionRecord;
    drafts: Record<string, DraftRecord>;
  } | null {
    const sub = this.submissions.find((s) => s.id === submissionId);
    if (!sub) return null;
    if (
      !canUserAccessSubmission({
        actor,
        submissionStudentId: sub.studentId,
        assignmentCourseId: sub.courseId,
      })
    ) {
      return null;
    }
    const assignment = this.assignments.find((a) => a.id === sub.assignmentId);
    if (!assignment) return null;

    if (actor.role === 'student') {
      return {
        assignment,
        submission: this.stripReviewerPrivateFields(sub),
        drafts: {},
      };
    }

    const drafts: Record<string, DraftRecord> = {};
    for (const version of sub.versions) {
      const d = this.drafts.get(version.id);
      if (d) drafts[version.id] = d;
    }

    return {
      assignment,
      submission: sub,
      drafts,
    };
  }

  createAssignment(
    actor: UserProfile,
    payload: {
      courseId: string;
      title: string;
      instructions: string;
      acceptedTypes: AcceptedFileType[];
      maxFileSizeBytes: number;
      deadlineAt: string;
      timezone?: string;
      latePolicy: LatePolicy;
    }
  ): { assignment?: Assignment; error?: string; statusCode?: number } {
    if (!canUserManageAssignment(actor, payload.courseId)) {
      return { error: 'Only assigned course reviewers can create assignments.', statusCode: 403 };
    }
    const validation = validateAssignmentPayload(payload);
    if (!validation.valid) {
      return { error: validation.error, statusCode: 400 };
    }
    const course = this.courses.find((c) => c.id === payload.courseId);
    if (!course) {
      return { error: 'Course not found.', statusCode: 404 };
    }
    const now = new Date().toISOString();
    const assignment: Assignment = {
      id: `asgn-${crypto.randomBytes(4).toString('hex')}`,
      courseId: course.id,
      courseCode: course.code,
      courseTitle: course.title,
      title: payload.title.trim(),
      instructions: payload.instructions.trim(),
      acceptedTypes: [...payload.acceptedTypes],
      maxFileSizeBytes: payload.maxFileSizeBytes,
      deadlineAt: new Date(payload.deadlineAt).toISOString(),
      timezone: payload.timezone || course.timezone || DEFAULT_TIMEZONE,
      latePolicy: payload.latePolicy,
      createdAt: now,
      updatedAt: now,
    };
    this.assignments.unshift(assignment);
    return { assignment };
  }

  updateAssignment(
    actor: UserProfile,
    assignmentId: string,
    payload: {
      title: string;
      instructions: string;
      acceptedTypes: AcceptedFileType[];
      maxFileSizeBytes: number;
      deadlineAt: string;
      timezone?: string;
      latePolicy: LatePolicy;
    }
  ): { assignment?: Assignment; error?: string; statusCode?: number } {
    const existing = this.assignments.find((a) => a.id === assignmentId);
    if (!existing) {
      return { error: 'Assignment not found.', statusCode: 404 };
    }
    if (!canUserManageAssignment(actor, existing.courseId)) {
      return { error: 'Only assigned course reviewers can edit this assignment.', statusCode: 403 };
    }
    const validation = validateAssignmentPayload(payload);
    if (!validation.valid) {
      return { error: validation.error, statusCode: 400 };
    }
    existing.title = payload.title.trim();
    existing.instructions = payload.instructions.trim();
    existing.acceptedTypes = [...payload.acceptedTypes];
    existing.maxFileSizeBytes = payload.maxFileSizeBytes;
    existing.deadlineAt = new Date(payload.deadlineAt).toISOString();
    existing.timezone = payload.timezone || existing.timezone;
    existing.latePolicy = payload.latePolicy;
    existing.updatedAt = new Date().toISOString();

    for (const sub of this.submissions) {
      if (sub.assignmentId === existing.id) {
        sub.assignmentTitle = existing.title;
      }
    }
    return { assignment: existing };
  }

  submitVersion(params: {
    actor: UserProfile;
    assignmentId: string;
    originalFilename: string;
    mimeType: string;
    idempotencyKey: string;
    buffer: Buffer;
  }): { version?: SubmissionVersion; submission?: SubmissionRecord; error?: string; statusCode?: number } {
    const { actor, assignmentId, originalFilename, mimeType, idempotencyKey, buffer } = params;
    if (actor.role !== 'student') {
      return { error: 'Only enrolled students can submit coursework.', statusCode: 403 };
    }

    const assignment = this.assignments.find((a) => a.id === assignmentId);
    if (!assignment) {
      return { error: 'Assignment not found.', statusCode: 404 };
    }
    if (!actor.courseIds.includes(assignment.courseId)) {
      return { error: 'You are not enrolled in this course.', statusCode: 403 };
    }

    const nowIso = new Date().toISOString();
    const deadlineEval = evaluateDeadline(nowIso, assignment.deadlineAt, assignment.latePolicy);
    if (!deadlineEval.allowed) {
      return { error: deadlineEval.reason, statusCode: 422 };
    }

    const fileCheck = validateSubmissionFile({
      filename: originalFilename,
      mimeType,
      sizeBytes: buffer.length,
      headerBytes: new Uint8Array(buffer.subarray(0, 8)),
      acceptedTypes: assignment.acceptedTypes,
      maxFileSizeBytes: assignment.maxFileSizeBytes,
    });
    if (!fileCheck.valid || !fileCheck.ext) {
      return { error: fileCheck.error ?? 'Invalid file upload.', statusCode: 400 };
    }

    let sub = this.submissions.find(
      (s) => s.assignmentId === assignment.id && s.studentId === actor.id
    );
    if (!sub) {
      sub = {
        id: `sub-${crypto.randomBytes(4).toString('hex')}`,
        assignmentId: assignment.id,
        courseId: assignment.courseId,
        courseCode: assignment.courseCode,
        assignmentTitle: assignment.title,
        studentId: actor.id,
        studentName: actor.fullName,
        studentEmail: actor.email,
        latestVersionNumber: 0,
        status: 'not_submitted',
        updatedAt: nowIso,
        versions: [],
      };
      this.submissions.push(sub);
    }

    const alloc = allocateNextVersionNumber(sub.versions, idempotencyKey);
    if (alloc.isDuplicate) {
      const existing = sub.versions.find((v) => v.versionNumber === alloc.versionNumber)!;
      return {
        version: { ...existing, similarityReport: undefined },
        submission: this.stripReviewerPrivateFields(sub),
      };
    }

    const versionId = `ver-${crypto.randomBytes(5).toString('hex')}`;
    const safeFilename = sanitizeFilename(originalFilename);
    let extractedDocs: TextDocumentChunk[] = [];
    let archiveEntries;
    let previewTextExcerpt = '';

    if (fileCheck.ext === 'zip') {
      const inspected = inspectAndExtractZip(new Uint8Array(buffer));
      archiveEntries = inspected.entries;
      extractedDocs = inspected.documents;
      previewTextExcerpt = inspected.documents
        .slice(0, 5)
        .map((d) => `--- ${d.filename} ---\n${d.content.slice(0, 1400)}`)
        .join('\n\n');
    } else {
      const extractedText = extractTextFromPdfBuffer(new Uint8Array(buffer));
      extractedDocs = [{ filename: safeFilename, content: extractedText }];
      previewTextExcerpt = extractedText.slice(0, 2400);
    }

    // Write verified file to isolated disk storage (atomic cleanup on failure)
    let writtenPath: string | null = null;
    try {
      writtenPath = this.writeDemoFile(
        versionId,
        safeFilename,
        fileCheck.ext === 'pdf' ? 'application/pdf' : 'application/zip',
        buffer,
        extractedDocs
      );
    } catch {
      if (writtenPath && fs.existsSync(writtenPath)) {
        fs.unlinkSync(writtenPath);
      }
      return { error: 'Could not persist uploaded file cleanly. Please retry.', statusCode: 500 };
    }

    const receiptCode = `RD-${crypto.randomBytes(4).toString('hex').toUpperCase()}-V${alloc.versionNumber}`;
    const initialSimilarity: SimilarityReport = {
      id: `sim-${versionId}`,
      submissionVersionId: versionId,
      status: 'running',
      overallScorePercent: 0,
      peerScorePercent: 0,
      publicRepoScorePercent: 0,
      filesAnalyzed: extractedDocs.length,
      matchedSources: [],
      startedAt: nowIso,
      completedAt: null,
      errorMessage: null,
    };

    const createdVersion: SubmissionVersion = {
      id: versionId,
      submissionId: sub.id,
      assignmentId: assignment.id,
      studentId: actor.id,
      versionNumber: alloc.versionNumber,
      idempotencyKey,
      originalFilename: safeFilename,
      mimeType: fileCheck.ext === 'pdf' ? 'application/pdf' : 'application/zip',
      fileExt: fileCheck.ext,
      fileSizeBytes: buffer.length,
      sha256Checksum: crypto.createHash('sha256').update(buffer).digest('hex'),
      submittedAt: nowIso,
      isLate: deadlineEval.isLate,
      receiptCode,
      archiveEntries,
      previewTextExcerpt,
      decisions: [],
      similarityReport: initialSimilarity,
    };

    sub.versions.push(createdVersion);
    sub.latestVersionNumber = alloc.versionNumber;
    sub.status = 'submitted';
    sub.updatedAt = nowIso;

    // Broadcast new version arrival so open reviewers get stale-version alerts immediately
    this.emit({
      type: 'version:created',
      submissionId: sub.id,
      versionNumber: createdVersion.versionNumber,
      versionId: createdVersion.id,
      studentName: sub.studentName,
    });

    // Launch non-blocking background similarity job
    this.scheduleSimilarityJob(sub, createdVersion);

    return {
      version: { ...createdVersion, similarityReport: undefined },
      submission: this.stripReviewerPrivateFields(sub),
    };
  }

  scheduleSimilarityJob(sub: SubmissionRecord, targetVersion: SubmissionVersion): void {
    const fileRecord = this.files.get(targetVersion.id);
    if (!fileRecord) return;

    const run = () => {
      const previousCorpus: ComparisonCorpusEntry[] = [];
      for (const otherSub of this.submissions) {
        if (otherSub.courseId !== sub.courseId) continue;
        for (const otherVer of otherSub.versions) {
          if (otherVer.id === targetVersion.id) continue;
          const otherFile = this.files.get(otherVer.id);
          if (!otherFile || otherFile.extractedDocs.length === 0) continue;
          previousCorpus.push({
            id: otherVer.id,
            sourceType: 'previous_submission',
            sourceLabel: `${otherSub.studentName} (${otherSub.assignmentTitle.split(':')[0]} · v${otherVer.versionNumber})`,
            sourceDetail: otherVer.originalFilename,
            studentId: otherSub.studentId,
            documents: otherFile.extractedDocs,
          });
        }
      }

      const analysis = analyzeSubmissionSimilarity({
        documents: fileRecord.extractedDocs,
        studentId: sub.studentId,
        previousSubmissions: previousCorpus,
      });

      const completedReport: SimilarityReport = {
        id: targetVersion.similarityReport?.id ?? `sim-${targetVersion.id}`,
        submissionVersionId: targetVersion.id,
        status: 'completed',
        overallScorePercent: analysis.overallScorePercent,
        peerScorePercent: analysis.peerScorePercent,
        publicRepoScorePercent: analysis.publicRepoScorePercent,
        filesAnalyzed: analysis.filesAnalyzed,
        matchedSources: analysis.matchedSources,
        startedAt: targetVersion.similarityReport?.startedAt ?? new Date().toISOString(),
        completedAt: new Date().toISOString(),
        errorMessage: null,
      };
      targetVersion.similarityReport = completedReport;

      this.emit({
        type: 'similarity:updated',
        submissionId: sub.id,
        submissionVersionId: targetVersion.id,
        report: completedReport,
      });
    };

    // Execute asynchronously on background timer so submission returns immediately
    setTimeout(run, 450);
  }

  rerunSimilarity(actor: UserProfile, versionId: string): { report?: SimilarityReport; error?: string; statusCode?: number } {
    const found = this.findVersion(versionId);
    if (!found) return { error: 'Submission version not found.', statusCode: 404 };
    if (actor.role !== 'reviewer' || !actor.courseIds.includes(found.submission.courseId)) {
      return { error: 'Unauthorized to run similarity analysis.', statusCode: 403 };
    }
    const runningReport: SimilarityReport = {
      id: found.version.similarityReport?.id ?? `sim-${versionId}`,
      submissionVersionId: versionId,
      status: 'running',
      overallScorePercent: found.version.similarityReport?.overallScorePercent ?? 0,
      peerScorePercent: found.version.similarityReport?.peerScorePercent ?? 0,
      publicRepoScorePercent: found.version.similarityReport?.publicRepoScorePercent ?? 0,
      filesAnalyzed: found.version.similarityReport?.filesAnalyzed ?? 0,
      matchedSources: found.version.similarityReport?.matchedSources ?? [],
      startedAt: new Date().toISOString(),
      completedAt: null,
      errorMessage: null,
    };
    found.version.similarityReport = runningReport;
    this.scheduleSimilarityJob(found.submission, found.version);
    return { report: runningReport };
  }

  saveDraft(
    actor: UserProfile,
    versionId: string,
    draftText: string
  ): { draft?: DraftRecord; error?: string; statusCode?: number } {
    const found = this.findVersion(versionId);
    if (!found) return { error: 'Submission version not found.', statusCode: 404 };
    if (actor.role !== 'reviewer' || !actor.courseIds.includes(found.submission.courseId)) {
      return { error: 'Only assigned reviewers can save private drafts.', statusCode: 403 };
    }
    const record: DraftRecord = {
      submissionVersionId: versionId,
      reviewerId: actor.id,
      draftText,
      updatedByName: actor.fullName,
      updatedAt: new Date().toISOString(),
    };
    this.drafts.set(versionId, record);
    return { draft: record };
  }

  publishReviewDecision(params: {
    actor: UserProfile;
    versionId: string;
    decision: ReviewDecisionType;
    grade?: string | null;
    feedback: string;
    expectedLatestVersionNumber?: number;
  }): { decisionRecord?: ReviewDecision; submission?: SubmissionRecord; error?: string; statusCode?: number } {
    const { actor, versionId, decision, grade, feedback, expectedLatestVersionNumber } = params;
    const found = this.findVersion(versionId);
    if (!found) return { error: 'Submission version not found.', statusCode: 404 };

    const { submission, version } = found;
    if (actor.role !== 'reviewer' || !actor.courseIds.includes(submission.courseId)) {
      return { error: 'Only assigned reviewers can publish reviews.', statusCode: 403 };
    }

    const staleCheck = checkStaleVersionReview(
      version.versionNumber,
      submission.latestVersionNumber
    );
    if (
      staleCheck.isStale ||
      (typeof expectedLatestVersionNumber === 'number' &&
        expectedLatestVersionNumber < submission.latestVersionNumber)
    ) {
      return {
        error:
          staleCheck.message ??
          `Version ${submission.latestVersionNumber} is now the latest version. Review the latest version before changing the submission status.`,
        statusCode: 409,
      };
    }

    const validation = validateReviewDecision(decision, feedback);
    if (!validation.valid) {
      return { error: validation.error, statusCode: 400 };
    }

    const gradeCheck = normalizeGradeInput(grade);
    if (!gradeCheck.valid) {
      return { error: gradeCheck.error, statusCode: 400 };
    }

    const now = new Date().toISOString();
    const trimmed = feedback.trim();
    const record: ReviewDecision = {
      id: `dec-${crypto.randomBytes(4).toString('hex')}`,
      submissionId: submission.id,
      submissionVersionId: version.id,
      versionNumber: version.versionNumber,
      reviewerId: actor.id,
      reviewerName: actor.fullName,
      decision,
      grade: gradeCheck.value,
      feedback: trimmed || 'Reviewed and approved with no revisions required.',
      publishedAt: now,
    };

    version.decisions.push(record);
    submission.status = decision;
    submission.updatedAt = now;
    // Clear unpublished draft for this version once published
    this.drafts.delete(version.id);

    this.emit({
      type: 'review:published',
      submissionId: submission.id,
      submissionVersionId: version.id,
      decision: record,
      status: submission.status,
    });

    return { decisionRecord: record, submission };
  }

  exportInstructorCsv(
    actor: UserProfile,
    filters?: { assignmentId?: string; status?: string; search?: string }
  ): { csv?: string; rowCount?: number; error?: string; statusCode?: number } {
    if (actor.role !== 'reviewer') {
      return { error: 'Only assigned course instructors can export review reports.', statusCode: 403 };
    }

    const assignmentFilter = filters?.assignmentId && filters.assignmentId !== 'all' ? filters.assignmentId : null;
    const statusFilter = filters?.status && filters.status !== 'all' ? filters.status : null;
    const query = (filters?.search ?? '').trim().toLowerCase();

    const scopedSubmissions = this.submissions.filter((sub) => {
      if (!actor.courseIds.includes(sub.courseId)) return false;
      if (sub.versions.length === 0) return false;
      if (assignmentFilter && sub.assignmentId !== assignmentFilter) return false;
      if (statusFilter && sub.status !== statusFilter) return false;
      if (query) {
        const latest = sub.versions[sub.versions.length - 1];
        const matches =
          sub.studentName.toLowerCase().includes(query) ||
          sub.studentEmail.toLowerCase().includes(query) ||
          sub.assignmentTitle.toLowerCase().includes(query) ||
          (latest?.originalFilename.toLowerCase().includes(query) ?? false);
        if (!matches) return false;
      }
      return true;
    });

    const tzMap: Record<string, string> = {};
    for (const a of this.assignments) {
      tzMap[a.id] = a.timezone || DEFAULT_TIMEZONE;
    }

    const rows = buildInstructorCsvRows(scopedSubmissions, tzMap);
    const csv = buildInstructorCsvReport(rows);
    return { csv, rowCount: rows.length };
  }

  findVersion(versionId: string): { submission: SubmissionRecord; version: SubmissionVersion } | null {
    for (const submission of this.submissions) {
      const version = submission.versions.find((v) => v.id === versionId);
      if (version) return { submission, version };
    }
    return null;
  }

  getAuthorizedFile(actor: UserProfile, versionId: string): StoredFileBlob | null {
    const found = this.findVersion(versionId);
    if (!found) return null;
    if (
      !canUserAccessSubmission({
        actor,
        submissionStudentId: found.submission.studentId,
        assignmentCourseId: found.submission.courseId,
      })
    ) {
      return null;
    }
    return this.files.get(versionId) ?? null;
  }
}

export type DemoBroadcastEvent =
  | {
      type: 'version:created';
      submissionId: string;
      versionNumber: number;
      versionId: string;
      studentName: string;
    }
  | {
      type: 'similarity:updated';
      submissionId: string;
      submissionVersionId: string;
      report: SimilarityReport;
    }
  | {
      type: 'review:published';
      submissionId: string;
      submissionVersionId: string;
      decision: ReviewDecision;
      status: string;
    };
