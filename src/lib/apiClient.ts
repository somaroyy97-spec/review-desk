import type {
  AcceptedFileType,
  Assignment,
  Course,
  LatePolicy,
  ReviewDecision,
  ReviewDecisionType,
  ReviewQueueItem,
  SignedFileResponse,
  SimilarityReport,
  StudentAssignmentItem,
  SubmissionRecord,
  SubmissionVersion,
  UserProfile,
} from '../types/reviewDesk';

export type AppMode = 'demo' | 'supabase';

export interface AuthRequestContext {
  mode: AppMode;
  demoUserId?: string;
  accessToken?: string;
}

export interface AppConfigResponse {
  supabaseConfigured: boolean;
  demoEnabled?: boolean;
  wsEnabled?: boolean;
  demoUsers: UserProfile[];
  demoCourses: Course[];
  landingPreview: StudentAssignmentItem;
}

function buildHeaders(ctx: AuthRequestContext, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-ReviewDesk-Client': '1',
    ...extra,
  };
  if (ctx.mode === 'demo') {
    headers['X-ReviewDesk-Mode'] = 'demo';
    if (ctx.demoUserId) headers['X-Demo-User-Id'] = ctx.demoUserId;
  } else if (ctx.accessToken) {
    headers['Authorization'] = `Bearer ${ctx.accessToken}`;
  }
  return headers;
}

async function parseJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((body as { error?: string }).error || `Request failed (${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return body as T;
}

export async function fetchAppConfig(): Promise<AppConfigResponse> {
  const res = await fetch('/api/config', { cache: 'no-store', credentials: 'same-origin' });
  return parseJson<AppConfigResponse>(res);
}

export async function loginWithPasswordApi(
  email: string,
  password: string
): Promise<{ user: UserProfile; courses: Course[]; mode: AppMode; realtimeToken?: string }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-ReviewDesk-Client': '1',
    },
    body: JSON.stringify({ email, password }),
  });
  return parseJson(res);
}

export async function logoutApi(): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-ReviewDesk-Client': '1' },
  }).catch(() => {});
}

export async function requestPasswordResetApi(email: string): Promise<{ message: string }> {
  const res = await fetch('/api/auth/reset-password', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-ReviewDesk-Client': '1',
    },
    body: JSON.stringify({ email, redirectTo: `${window.location.origin}/auth/callback` }),
  });
  return parseJson(res);
}

export async function fetchMe(
  ctx: AuthRequestContext
): Promise<{ user: UserProfile; courses: Course[]; mode: AppMode; realtimeToken?: string }> {
  const res = await fetch('/api/me', {
    headers: buildHeaders(ctx),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  return parseJson(res);
}

export async function fetchStudentAssignments(ctx: AuthRequestContext): Promise<StudentAssignmentItem[]> {
  const res = await fetch('/api/student/assignments', {
    headers: buildHeaders(ctx),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = await parseJson<{ items: StudentAssignmentItem[] }>(res);
  return data.items;
}

export async function fetchReviewerAssignments(ctx: AuthRequestContext): Promise<Assignment[]> {
  const res = await fetch('/api/reviewer/assignments', {
    headers: buildHeaders(ctx),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = await parseJson<{ assignments: Assignment[] }>(res);
  return data.assignments;
}

export async function createAssignmentApi(
  ctx: AuthRequestContext,
  payload: {
    courseId: string;
    title: string;
    instructions: string;
    acceptedTypes: AcceptedFileType[];
    maxFileSizeBytes: number;
    deadlineAt: string;
    timezone: string;
    latePolicy: LatePolicy;
  }
): Promise<Assignment> {
  const res = await fetch('/api/reviewer/assignments', {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(ctx, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ assignment: Assignment }>(res);
  return data.assignment;
}

export async function updateAssignmentApi(
  ctx: AuthRequestContext,
  assignmentId: string,
  payload: {
    title: string;
    instructions: string;
    acceptedTypes: AcceptedFileType[];
    maxFileSizeBytes: number;
    deadlineAt: string;
    timezone: string;
    latePolicy: LatePolicy;
  }
): Promise<Assignment> {
  const res = await fetch(`/api/reviewer/assignments/${encodeURIComponent(assignmentId)}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: buildHeaders(ctx, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ assignment: Assignment }>(res);
  return data.assignment;
}

export async function fetchReviewQueue(ctx: AuthRequestContext): Promise<ReviewQueueItem[]> {
  const res = await fetch('/api/reviewer/queue', {
    headers: buildHeaders(ctx),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = await parseJson<{ items: ReviewQueueItem[] }>(res);
  return data.items;
}

export async function fetchSubmissionDetail(
  ctx: AuthRequestContext,
  submissionId: string
): Promise<{
  assignment: Assignment;
  submission: SubmissionRecord;
  drafts: Record<string, { submissionVersionId: string; reviewerId: string; draftText: string; updatedByName: string; updatedAt: string }>;
}> {
  const res = await fetch(`/api/submissions/${encodeURIComponent(submissionId)}`, {
    headers: buildHeaders(ctx),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  return parseJson(res);
}

/**
 * Uploads a coursework file with real progress tracking and an explicit Idempotency-Key
 * so double-taps, retries, or reconnects never create duplicate versions.
 */
export function uploadSubmissionVersion(params: {
  ctx: AuthRequestContext;
  assignmentId: string;
  file: File;
  idempotencyKey: string;
  onProgress?: (percent: number) => void;
}): Promise<{ version: SubmissionVersion; submission?: SubmissionRecord }> {
  const { ctx, assignmentId, file, idempotencyKey, onProgress } = params;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/assignments/${encodeURIComponent(assignmentId)}/submissions`, true);
    xhr.withCredentials = true;

    const headers = buildHeaders(ctx, {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
      'X-File-Mime': file.type || 'application/octet-stream',
      'X-Idempotency-Key': idempotencyKey,
    });
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
        onProgress(pct);
      }
    };

    xhr.onerror = () => {
      reject(new Error('Connection interrupted during upload. Your selected file is preserved—tap Retry when back online.'));
    };

    xhr.onabort = () => {
      reject(new Error('Upload was cancelled.'));
    };

    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(xhr.responseText || '{}');
      } catch {
        // non-JSON fallback
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(body as { version: SubmissionVersion; submission?: SubmissionRecord });
      } else {
        reject(new Error(String(body.error || `Submission failed (HTTP ${xhr.status})`)));
      }
    };

    xhr.send(file);
  });
}

export async function saveReviewerDraft(
  ctx: AuthRequestContext,
  versionId: string,
  draftText: string
): Promise<{ draft: { submissionVersionId: string; draftText: string; updatedByName: string; updatedAt: string } }> {
  const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}/draft`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: buildHeaders(ctx, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ draftText }),
  });
  return parseJson(res);
}

export async function publishReviewDecisionApi(
  ctx: AuthRequestContext,
  versionId: string,
  payload: {
    decision: ReviewDecisionType;
    grade?: string | null;
    feedback: string;
    expectedLatestVersionNumber: number;
  }
): Promise<{ decision: ReviewDecision; submission?: SubmissionRecord }> {
  const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}/decision`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(ctx, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function downloadInstructorCsvApi(
  ctx: AuthRequestContext,
  filters?: { assignmentId?: string; status?: string; search?: string }
): Promise<{ filename: string; rowCount: number }> {
  const params = new URLSearchParams();
  if (filters?.assignmentId && filters.assignmentId !== 'all') {
    params.set('assignmentId', filters.assignmentId);
  }
  if (filters?.status && filters.status !== 'all') {
    params.set('status', filters.status);
  }
  if (filters?.search && filters.search.trim().length > 0) {
    params.set('search', filters.search.trim());
  }
  const qs = params.toString();
  const res = await fetch(`/api/reviewer/export-csv${qs ? `?${qs}` : ''}`, {
    headers: buildHeaders(ctx),
    credentials: 'same-origin',
    cache: 'no-store',
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(String((body as { error?: string }).error || `Export failed (HTTP ${res.status})`));
  }

  const csvText = await res.text();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match ? match[1] : `review-desk-grades-feedback.csv`;
  const rowCount = Number(res.headers.get('X-Export-Row-Count') || '0');

  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

  return { filename, rowCount };
}

export async function rerunSimilarityCheckApi(
  ctx: AuthRequestContext,
  versionId: string
): Promise<{ report: SimilarityReport }> {
  const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}/similarity/rerun`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(ctx),
  });
  return parseJson(res);
}

export async function fetchSignedFileUrl(
  ctx: AuthRequestContext,
  versionId: string,
  mode: 'preview' | 'download'
): Promise<SignedFileResponse> {
  const res = await fetch(
    `/api/versions/${encodeURIComponent(versionId)}/signed-url?mode=${encodeURIComponent(mode)}`,
    {
      headers: buildHeaders(ctx),
      credentials: 'same-origin',
      cache: 'no-store',
    }
  );
  return parseJson(res);
}
