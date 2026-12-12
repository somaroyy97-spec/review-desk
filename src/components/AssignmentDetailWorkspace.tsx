import { useId, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  RefreshCw,
  Upload,
  WifiOff,
} from 'lucide-react';
import { Button, StatusText, cn } from './ui/primitives';
import type {
  Assignment,
  SubmissionRecord,
  SubmissionVersion,
} from '../types/reviewDesk';
import {
  evaluateDeadline,
  formatAcceptedTypes,
  formatBytes,
  formatDateTimeWithZone,
  getAssignmentNextVersion,
  validateSubmissionFile,
} from '../lib/submissionRules';
import {
  fetchSignedFileUrl,
  uploadSubmissionVersion,
  type AuthRequestContext,
} from '../lib/apiClient';

interface AssignmentDetailWorkspaceProps {
  assignment: Assignment;
  submission: SubmissionRecord | null;
  authCtx?: AuthRequestContext;
  isOnline: boolean;
  previewMode?: boolean;
  onEnterDemoFromPreview?: () => void;
  onSubmissionConfirmed?: (updatedSubmission?: SubmissionRecord) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function AssignmentDetailWorkspace({
  assignment,
  submission,
  authCtx,
  isOnline,
  previewMode = false,
  onEnterDemoFromPreview,
  onSubmissionConfirmed,
  onBusyChange,
}: AssignmentDetailWorkspaceProps) {
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [confirmedReceipt, setConfirmedReceipt] = useState<SubmissionVersion | null>(null);
  const [downloadingVersionId, setDownloadingVersionId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const versions = submission?.versions ?? [];
  const sortedVersions = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);
  const latestVersion = sortedVersions[0] ?? null;
  const nextVersionNumber = getAssignmentNextVersion(submission?.latestVersionNumber ?? 0);
  const status = submission?.status ?? 'not_submitted';

  const revisionFeedback =
    status === 'revision_requested' && latestVersion
      ? latestVersion.decisions[latestVersion.decisions.length - 1] ?? null
      : null;

  const deadlineStatus = evaluateDeadline(
    new Date().toISOString(),
    assignment.deadlineAt,
    assignment.latePolicy
  );

  const handleFileChosen = (file: File | null) => {
    setSelectionError(null);
    setUploadError(null);
    setConfirmedReceipt(null);
    if (!file) return;

    const check = validateSubmissionFile({
      filename: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      acceptedTypes: assignment.acceptedTypes,
      maxFileSizeBytes: assignment.maxFileSizeBytes,
    });

    if (!check.valid) {
      setSelectedFile(null);
      setSelectionError(check.error ?? 'Invalid file selected.');
      return;
    }

    setSelectedFile(file);
    // Stable idempotency key per chosen file so retries / double-taps finalize once
    const key =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `rd-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setIdempotencyKey(key);
  };

  const handleReplaceClick = () => {
    setSelectionError(null);
    setUploadError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleSubmit = async () => {
    if (previewMode) {
      onEnterDemoFromPreview?.();
      return;
    }
    if (!selectedFile || !authCtx || uploading) return;
    if (!isOnline) {
      setUploadError(
        'You are offline. Your selected file is still ready—reconnect and tap Retry submission.'
      );
      return;
    }

    setUploadError(null);
    setUploading(true);
    setUploadProgress(8);
    onBusyChange?.(true);

    try {
      const result = await uploadSubmissionVersion({
        ctx: authCtx,
        assignmentId: assignment.id,
        file: selectedFile,
        idempotencyKey,
        onProgress: (pct) => setUploadProgress(pct),
      });
      setConfirmedReceipt(result.version);
      setSelectedFile(null);
      setIdempotencyKey('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      onSubmissionConfirmed?.(result.submission);
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? err.message
          : 'Upload could not be confirmed. Your file selection is preserved—try again.'
      );
    } finally {
      setUploading(false);
      onBusyChange?.(false);
    }
  };

  const handleDownloadVersion = async (version: SubmissionVersion) => {
    if (previewMode) {
      onEnterDemoFromPreview?.();
      return;
    }
    if (!authCtx) return;
    setDownloadError(null);
    setDownloadingVersionId(version.id);
    try {
      const signed = await fetchSignedFileUrl(authCtx, version.id, 'download');
      const a = document.createElement('a');
      a.href = signed.url;
      a.download = signed.filename;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Unable to download file right now.');
    } finally {
      setDownloadingVersionId(null);
    }
  };

  return (
    <div className="rounded-2xl border border-[#DCE6E1] bg-white overflow-hidden">
      {/* Assignment Header */}
      <div className="p-5 sm:p-7 border-b border-[#E6EEEA]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
            <span className="font-medium text-[#115E3C]">{assignment.courseCode}</span>
            <span aria-hidden="true">·</span>
            <span>{assignment.courseTitle}</span>
            {previewMode && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#475650]">Interactive workspace preview</span>
              </>
            )}
          </div>
          <StatusText status={status} />
        </div>

        <h2 className="mt-2.5 text-xl sm:text-2xl font-semibold tracking-tight text-[#0B1210]">
          {assignment.title}
        </h2>

        <p className="mt-3 text-sm sm:text-[15px] leading-relaxed text-[#3E4D47] max-w-3xl">
          {assignment.instructions}
        </p>

        {/* Unboxed tabular metadata strip */}
        <dl className="mt-5 pt-4 border-t border-[#EDF3F0] grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <div>
            <dt className="text-xs text-[#61716A]">Deadline ({assignment.timezone})</dt>
            <dd className="mt-1 font-medium text-[#0B1210] font-mono text-[13px] tabular-nums">
              {formatDateTimeWithZone(assignment.deadlineAt, assignment.timezone)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#61716A]">Accepted formats &amp; limit</dt>
            <dd className="mt-1 font-medium text-[#0B1210] text-[13px] tabular-nums">
              {formatAcceptedTypes(assignment.acceptedTypes)} · up to {formatBytes(assignment.maxFileSizeBytes)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#61716A]">Late-submission policy</dt>
            <dd className="mt-1 font-medium text-[#0B1210] text-[13px]">
              {assignment.latePolicy === 'block_late'
                ? 'Strict cutoff (blocked after deadline)'
                : 'Accepted with Late receipt flag'}
            </dd>
          </div>
        </dl>
      </div>

      {/* Main Content Body: Reading order on mobile keeps Feedback -> File Picker -> Submit -> Receipt -> History */}
      <div className="p-5 sm:p-7 space-y-6">
        {/* Revision feedback positioned explicitly ABOVE upload control */}
        {revisionFeedback && (
          <section
            aria-label="Revision feedback"
            className="rounded-xl border border-[#F2D28B] bg-[#FEF9EC] p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#9A5004]">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-semibold">
                  Revision requested on Version {revisionFeedback.versionNumber}
                </h3>
              </div>
              <span className="text-xs text-[#7D4B16] font-mono tabular-nums">
                {formatDateTimeWithZone(revisionFeedback.publishedAt, assignment.timezone)}
              </span>
            </div>
            <p className="mt-2.5 text-sm leading-relaxed text-[#3B2608]">
              {revisionFeedback.feedback}
            </p>
            <p className="mt-3 text-xs text-[#7D4B16]">
              Reviewed by <span className="font-medium">{revisionFeedback.reviewerName}</span> · Upload Version{' '}
              {nextVersionNumber} below to address this feedback.
            </p>
          </section>
        )}

        {/* Confirmed Submission Receipt (appears only after server confirmation) */}
        <AnimatePresence>
          {confirmedReceipt && (
            <motion.section
              key={confirmedReceipt.id}
              aria-live="polite"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="rounded-xl border border-[#B8E3CD] bg-[#EBF8F1] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#115E3C]">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <h3 className="text-sm font-semibold">
                    Submission confirmed · Version {confirmedReceipt.versionNumber}
                  </h3>
                </div>
                <span className="font-mono text-xs font-medium text-[#115E3C] tabular-nums">
                  Receipt {confirmedReceipt.receiptCode}
                </span>
              </div>

              <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="min-w-0">
                  <dt className="text-[#3C6A55]">File</dt>
                  <dd className="mt-0.5 font-medium text-[#0B1210] break-all">
                    {confirmedReceipt.originalFilename} ({formatBytes(confirmedReceipt.fileSizeBytes)})
                  </dd>
                </div>
                <div>
                  <dt className="text-[#3C6A55]">Server timestamp</dt>
                  <dd className="mt-0.5 font-mono font-medium text-[#0B1210] tabular-nums">
                    {formatDateTimeWithZone(confirmedReceipt.submittedAt, assignment.timezone)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#3C6A55]">Deadline</dt>
                  <dd className="mt-0.5 font-mono font-medium text-[#0B1210] tabular-nums">
                    {formatDateTimeWithZone(assignment.deadlineAt, assignment.timezone)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#3C6A55]">Timeliness</dt>
                  <dd className="mt-0.5 font-medium text-[#0B1210]">
                    {confirmedReceipt.isLate ? 'Submitted late' : 'On time'}
                  </dd>
                </div>
              </dl>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Distinct File Selection & Submission Control */}
        <section aria-label="Upload submission" className="rounded-xl border border-[#DCE6E1] bg-[#F9FCFA] p-4 sm:p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0B1210]">
                {status === 'revision_requested'
                  ? `Submit revision (Version ${nextVersionNumber})`
                  : latestVersion
                    ? `Upload a newer version (Version ${nextVersionNumber})`
                    : 'Submit your coursework (Version 1)'}
              </h3>
              <p className="mt-1 text-xs text-[#54645D]">
                Step 1: Choose your {formatAcceptedTypes(assignment.acceptedTypes)} file. Step 2: Confirm and submit.
              </p>
            </div>
            {!isOnline && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9A5004]">
                <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
                Offline — reconnect to submit
              </span>
            )}
          </div>

          <input
            ref={fileInputRef}
            id={fileInputId}
            type="file"
            accept={assignment.acceptedTypes.map((t) => `.${t}`).join(',')}
            className="sr-only"
            disabled={uploading || !deadlineStatus.allowed}
            onChange={(e) => handleFileChosen(e.target.files?.[0] ?? null)}
          />

          {!deadlineStatus.allowed ? (
            <div role="alert" className="mt-4 rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] p-3.5 text-sm text-[#9B1C1C]">
              {deadlineStatus.reason}
            </div>
          ) : !selectedFile ? (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFileChosen(e.dataTransfer.files?.[0] ?? null);
              }}
              className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-dashed border-[#BFD4C9] bg-white p-4 sm:p-5"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EAF6F0] text-[#115E3C]">
                  <Upload className="w-4 h-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#0B1210]">
                    Select a {formatAcceptedTypes(assignment.acceptedTypes)} file
                  </p>
                  <p className="mt-0.5 text-xs text-[#54645D]">
                    Drag and drop here or choose from your device. Max {formatBytes(assignment.maxFileSizeBytes)}.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {previewMode ? (
                  <Button variant="primary" size="md" onClick={onEnterDemoFromPreview}>
                    Try uploading v{nextVersionNumber} in demo
                  </Button>
                ) : (
                  <label
                    htmlFor={fileInputId}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full border border-[#D4DFD9] bg-white px-5 py-2.5 text-sm font-medium text-[#0B1210] hover:bg-[#F3FAF6] hover:border-[#B8E3CD] transition-colors cursor-pointer"
                  >
                    Choose file
                  </label>
                )}
              </div>
            </div>
          ) : (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="mt-4 rounded-xl border border-[#B8E3CD] bg-white p-4 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#115E3C]">
                    {selectedFile.name.toLowerCase().endsWith('.zip') ? (
                      <Archive className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <FileText className="w-4 h-4" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#0B1210] break-all">
                      {selectedFile.name}
                    </p>
                    <p className="mt-0.5 text-xs text-[#54645D] font-mono tabular-nums">
                      {formatBytes(selectedFile.size)} · Ready to submit as Version {nextVersionNumber}
                    </p>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={uploading}
                  onClick={handleReplaceClick}
                >
                  Replace
                </Button>
              </div>

              {uploading && (
                <div className="space-y-1.5" aria-live="polite">
                  <div className="flex items-center justify-between text-xs text-[#3D4C46]">
                    <span>Uploading and verifying file integrity…</span>
                    <span className="font-mono tabular-nums">{uploadProgress}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#E6EFEA]">
                    <div
                      className="h-full rounded-full bg-[#18794E] transition-transform duration-150 origin-left"
                      style={{ transform: `scaleX(${Math.max(0.05, uploadProgress / 100)})` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <p className="text-xs text-[#54645D]">
                  Previous versions and feedback remain preserved after submission.
                </p>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
                  {uploadError && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="md"
                      className="w-full sm:w-auto"
                      disabled={uploading || !isOnline}
                      onClick={handleSubmit}
                    >
                      <RefreshCw className="w-4 h-4" aria-hidden="true" />
                      Retry submission
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    className="w-full sm:w-auto"
                    disabled={uploading || !isOnline}
                    onClick={handleSubmit}
                  >
                    {uploading ? `Submitting version ${nextVersionNumber}…` : `Submit version ${nextVersionNumber}`}
                  </Button>
                </div>
              </div>
            </motion.div>
          )}

          {selectionError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{selectionError}</span>
            </div>
          )}

          {uploadError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] px-3.5 py-2.5 text-sm text-[#9B1C1C]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{uploadError}</span>
            </div>
          )}
        </section>

        {/* Submission History (immutable versions & published feedback) */}
        <section aria-label="Submission history">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E6EEEA]">
            <h3 className="text-sm font-semibold text-[#0B1210]">
              Submission history ({sortedVersions.length})
            </h3>
            <span className="text-xs text-[#61716A]">Every version is archived immutably</span>
          </div>

          {downloadError && (
            <div role="alert" className="mt-3 rounded-lg border border-[#F2C6C6] bg-[#FFF5F5] px-3 py-2 text-xs text-[#9B1C1C]">
              {downloadError}
            </div>
          )}

          {sortedVersions.length === 0 ? (
            <div className="py-6 text-sm text-[#54645D]">
              No versions submitted yet. Select a file above to submit Version 1.
            </div>
          ) : (
            <ol className="divide-y divide-[#EDF3F0]">
              {sortedVersions.map((ver) => {
                const isLatest = ver.versionNumber === latestVersion?.versionNumber;
                return (
                  <li key={ver.id} className="py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
                          <span className="font-mono font-semibold text-[#0B1210]">
                            v{ver.versionNumber}
                          </span>
                          {isLatest && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#115E3C] font-medium">Latest</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{ver.receiptCode}</span>
                          <span aria-hidden="true">·</span>
                          <span className={cn(ver.isLate ? 'text-[#9A5004] font-medium' : 'text-[#115E3C]')}>
                            {ver.isLate ? 'Late' : 'On time'}
                          </span>
                        </div>

                        <p className="mt-1 text-sm font-medium text-[#0B1210] break-all">
                          {ver.originalFilename}
                        </p>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#54645D] font-mono tabular-nums">
                          <span>{formatBytes(ver.fileSizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            {formatDateTimeWithZone(ver.submittedAt, assignment.timezone)}
                          </span>
                        </div>
                      </div>

                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={downloadingVersionId === ver.id}
                        onClick={() => handleDownloadVersion(ver)}
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{downloadingVersionId === ver.id ? 'Preparing…' : 'Download'}</span>
                      </Button>
                    </div>

                    {/* Published Feedback attached to this specific version */}
                    {ver.decisions.length > 0 && (
                      <div className="space-y-2 pl-3 sm:pl-4 border-l border-[#DCE6E1]">
                        {ver.decisions.map((dec) => (
                          <div
                            key={dec.id}
                            className={cn(
                              'rounded-xl border p-3.5 text-sm',
                              dec.decision === 'revision_requested'
                                ? 'border-[#F2D28B] bg-[#FEF9EC]'
                                : 'border-[#CBE9D9] bg-[#F3FBF7]'
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span
                                className={cn(
                                  'font-semibold',
                                  dec.decision === 'revision_requested' ? 'text-[#9A5004]' : 'text-[#115E3C]'
                                )}
                              >
                                {dec.decision === 'revision_requested'
                                  ? `Revision requested (v${dec.versionNumber})`
                                  : `Reviewed (v${dec.versionNumber})`}
                              </span>
                              <span className="font-mono text-[#54645D] tabular-nums">
                                {dec.reviewerName} · {formatDateTimeWithZone(dec.publishedAt, assignment.timezone)}
                              </span>
                            </div>
                            {dec.grade && (
                              <p className="mt-1.5 font-mono text-xs font-semibold text-[#0B1210]">
                                Grade: {dec.grade}
                              </p>
                            )}
                            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#1F2C27]">
                              {dec.feedback}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
