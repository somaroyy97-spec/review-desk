import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Clock,
  Download,
  Pencil,
  Plus,
  Search,
} from 'lucide-react';
import { Button, Dialog, DialogContent, StatusText, cn } from './ui/primitives';
import { SimilarityScoreInline } from './SimilarityPanel';
import { ReviewerSubmissionWorkspace } from './ReviewerSubmissionWorkspace';
import {
  createAssignmentApi,
  downloadInstructorCsvApi,
  updateAssignmentApi,
  type AppMode,
  type AuthRequestContext,
} from '../lib/apiClient';
import {
  formatAcceptedTypes,
  formatBytes,
  formatDateTimeWithZone,
  validateAssignmentPayload,
} from '../lib/submissionRules';
import type {
  AcceptedFileType,
  Assignment,
  Course,
  LatePolicy,
  ReviewQueueItem,
  SubmissionStatus,
  UserProfile,
} from '../types/reviewDesk';

interface ReviewerPortalProps {
  view: 'reviewer_queue' | 'reviewer_assignments';
  actor: UserProfile;
  mode: AppMode;
  wsEnabled?: boolean;
  courses: Course[];
  assignments: Assignment[];
  queueItems: ReviewQueueItem[];
  loading: boolean;
  error: string | null;
  authCtx: AuthRequestContext;
  isOnline: boolean;
  selectedSubmissionId: string | null;
  onSelectSubmission: (submissionId: string | null) => void;
  onRefreshAll: () => void;
  onBusyChange: (busy: boolean) => void;
}

type QueueStatusFilter = 'all' | 'submitted' | 'revision_requested' | 'reviewed';

function toDatetimeLocalValue(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return '2026-12-28T23:59';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ReviewerPortal({
  view,
  actor,
  mode,
  wsEnabled = true,
  courses,
  assignments,
  queueItems,
  loading,
  error,
  authCtx,
  isOnline,
  selectedSubmissionId,
  onSelectSubmission,
  onRefreshAll,
  onBusyChange,
}: ReviewerPortalProps) {
  // Queue filters preserved across opening a submission and returning via Back to queue
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<QueueStatusFilter>('all');
  const [assignmentFilter, setAssignmentFilter] = useState<string>('all');
  const savedScrollYRef = useRef<number>(0);

  // Assignment create/edit dialog state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingAssignment, setEditingAssignment] = useState<Assignment | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formInstructions, setFormInstructions] = useState('');
  const [formDeadline, setFormDeadline] = useState('2026-12-28T23:59');
  const [formAllowPdf, setFormAllowPdf] = useState(true);
  const [formAllowZip, setFormAllowZip] = useState(true);
  const [formMaxSizeMb, setFormMaxSizeMb] = useState('15');
  const [formLatePolicy, setFormLatePolicy] = useState<LatePolicy>('allow_late');
  const [formError, setFormError] = useState<string | null>(null);
  const [formSaving, setFormSaving] = useState(false);

  // Instructor CSV export state
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const handleExportCsv = async () => {
    setExportNotice(null);
    if (!isOnline) {
      setExportNotice({ kind: 'error', text: 'You are offline. Reconnect to export the CSV report.' });
      return;
    }
    setExportingCsv(true);
    try {
      const result = await downloadInstructorCsvApi(authCtx, {
        assignmentId: assignmentFilter,
        status: statusFilter,
        search: searchQuery,
      });
      setExportNotice({
        kind: 'ok',
        text: `Exported ${result.rowCount} ${result.rowCount === 1 ? 'row' : 'rows'} to ${result.filename}.`,
      });
    } catch (err) {
      setExportNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to export CSV report.',
      });
    } finally {
      setExportingCsv(false);
    }
  };

  const openSubmission = (subId: string) => {
    savedScrollYRef.current = window.scrollY;
    onSelectSubmission(subId);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleBackToQueue = () => {
    onSelectSubmission(null);
    requestAnimationFrame(() => {
      window.scrollTo({ top: savedScrollYRef.current, behavior: 'auto' });
    });
  };

  // Live refresh similarity updates in the queue via WebSocket when in local demo mode
  useEffect(() => {
    if (mode !== 'demo' || !wsEnabled || selectedSubmissionId) return;
    let ws: WebSocket | null = null;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws/review`);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data));
          if (msg.type === 'similarity:updated' || msg.type === 'version:created') {
            onRefreshAll();
          }
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }
    return () => {
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        } else if (ws.readyState === WebSocket.CONNECTING) {
          const closingSocket = ws;
          closingSocket.onopen = () => closingSocket.close();
          closingSocket.onmessage = null;
        }
      }
    };
  }, [mode, wsEnabled, selectedSubmissionId, onRefreshAll]);

  const filteredQueue = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return queueItems.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (assignmentFilter !== 'all' && item.assignmentId !== assignmentFilter) return false;
      if (!q) return true;
      return (
        item.studentName.toLowerCase().includes(q) ||
        item.studentEmail.toLowerCase().includes(q) ||
        item.assignmentTitle.toLowerCase().includes(q) ||
        item.originalFilename.toLowerCase().includes(q)
      );
    });
  }, [queueItems, searchQuery, statusFilter, assignmentFilter]);

  const openCreateDialog = () => {
    setEditingAssignment(null);
    setFormTitle('');
    setFormInstructions('');
    setFormDeadline('2026-12-28T23:59');
    setFormAllowPdf(true);
    setFormAllowZip(true);
    setFormMaxSizeMb('15');
    setFormLatePolicy('allow_late');
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditDialog = (asgn: Assignment) => {
    setEditingAssignment(asgn);
    setFormTitle(asgn.title);
    setFormInstructions(asgn.instructions);
    setFormDeadline(toDatetimeLocalValue(asgn.deadlineAt));
    setFormAllowPdf(asgn.acceptedTypes.includes('pdf'));
    setFormAllowZip(asgn.acceptedTypes.includes('zip'));
    setFormMaxSizeMb(String(Math.round(asgn.maxFileSizeBytes / (1024 * 1024))));
    setFormLatePolicy(asgn.latePolicy);
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSaveAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const acceptedTypes: AcceptedFileType[] = [];
    if (formAllowPdf) acceptedTypes.push('pdf');
    if (formAllowZip) acceptedTypes.push('zip');
    const maxFileSizeBytes = Number(formMaxSizeMb) * 1024 * 1024;
    const deadlineIso = new Date(formDeadline).toISOString();

    const check = validateAssignmentPayload({
      title: formTitle,
      instructions: formInstructions,
      deadlineAt: deadlineIso,
      acceptedTypes,
      maxFileSizeBytes,
    });
    if (!check.valid) {
      setFormError(check.error ?? 'Check assignment fields.');
      return;
    }

    if (!isOnline) {
      setFormError('You are offline. Reconnect to save assignment changes.');
      return;
    }

    setFormSaving(true);
    try {
      const targetCourseId = editingAssignment?.courseId ?? courses[0]?.id ?? actor.courseIds[0];
      if (editingAssignment) {
        await updateAssignmentApi(authCtx, editingAssignment.id, {
          title: formTitle,
          instructions: formInstructions,
          acceptedTypes,
          maxFileSizeBytes,
          deadlineAt: deadlineIso,
          timezone: editingAssignment.timezone || 'Asia/Kolkata',
          latePolicy: formLatePolicy,
        });
      } else {
        await createAssignmentApi(authCtx, {
          courseId: targetCourseId,
          title: formTitle,
          instructions: formInstructions,
          acceptedTypes,
          maxFileSizeBytes,
          deadlineAt: deadlineIso,
          timezone: 'Asia/Kolkata',
          latePolicy: formLatePolicy,
        });
      }
      setEditorOpen(false);
      onRefreshAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save assignment.');
    } finally {
      setFormSaving(false);
    }
  };

  // Active Submission Review View (Full-screen on mobile, split layout on desktop)
  if (selectedSubmissionId) {
    return (
      <ReviewerSubmissionWorkspace
        submissionId={selectedSubmissionId}
        actor={actor}
        mode={mode}
        wsEnabled={wsEnabled}
        authCtx={authCtx}
        isOnline={isOnline}
        onBackToQueue={handleBackToQueue}
        onQueueNeedsRefresh={onRefreshAll}
        onBusyChange={onBusyChange}
      />
    );
  }

  if (loading && queueItems.length === 0 && assignments.length === 0) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-8 w-52 rounded-lg bg-[#EBF3EF] animate-pulse" />
        <div className="h-64 rounded-2xl border border-[#DCE6E1] bg-white animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="rounded-2xl border border-[#F2C6C6] bg-[#FFF5F5] p-6 space-y-3">
        <p className="text-sm font-medium text-[#9B1C1C]">{error}</p>
        <Button variant="secondary" size="sm" onClick={onRefreshAll}>
          Retry
        </Button>
      </div>
    );
  }

  // Reviewer Assignments Management View
  if (view === 'reviewer_assignments') {
    return (
      <section aria-label="Course assignments" className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#0B1210]">
              Course Assignments
            </h1>
            <p className="mt-1 text-sm text-[#4D5D56]">
              Create and configure lab prompts, accepted formats, size caps, and late-submission policies.
            </p>
          </div>
          <Button variant="primary" size="md" onClick={openCreateDialog}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New assignment</span>
          </Button>
        </div>

        <div className="rounded-2xl border border-[#DCE6E1] bg-white divide-y divide-[#EDF3F0]">
          {assignments.map((asgn) => (
            <div
              key={asgn.id}
              className="p-5 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
                  <span className="font-medium text-[#115E3C]">{asgn.courseCode}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatAcceptedTypes(asgn.acceptedTypes)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Max {formatBytes(asgn.maxFileSizeBytes)}</span>
                </div>
                <h2 className="text-base font-semibold text-[#0B1210]">{asgn.title}</h2>
                <p className="text-sm text-[#4D5D56] line-clamp-2 max-w-2xl">{asgn.instructions}</p>
                <div className="flex flex-wrap items-center gap-3 text-xs text-[#54645D] font-mono tabular-nums pt-0.5">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    Due {formatDateTimeWithZone(asgn.deadlineAt, asgn.timezone)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {asgn.latePolicy === 'block_late' ? 'Strict cutoff' : 'Late allowed with flag'}
                  </span>
                </div>
              </div>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => openEditDialog(asgn)}
                aria-label={`Edit ${asgn.title}`}
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Edit</span>
              </Button>
            </div>
          ))}
        </div>

        {/* Create / Edit Assignment Dialog */}
        <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
          <DialogContent
            title={editingAssignment ? 'Edit assignment' : 'Create new assignment'}
            description="Configure coursework instructions, deadline in Asia/Kolkata, accepted file formats, and late policy."
          >
            <form onSubmit={handleSaveAssignment} className="space-y-4">
              <div>
                <label htmlFor="asgn-title" className="block text-xs font-medium text-[#2A3832]">
                  Assignment title
                </label>
                <input
                  id="asgn-title"
                  type="text"
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Lab 07: GraphQL Caching & Error Boundaries"
                  className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3.5 text-sm text-[#0B1210] focus:border-[#18794E] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="asgn-instructions" className="block text-xs font-medium text-[#2A3832]">
                  Instructions
                </label>
                <textarea
                  id="asgn-instructions"
                  rows={4}
                  required
                  value={formInstructions}
                  onChange={(e) => setFormInstructions(e.target.value)}
                  placeholder="Describe deliverables, accessibility requirements, and grading expectations."
                  className="mt-1.5 w-full rounded-xl border border-[#CFDCD5] bg-white px-3.5 py-2.5 text-sm text-[#0B1210] focus:border-[#18794E] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="asgn-deadline" className="block text-xs font-medium text-[#2A3832]">
                    Deadline (Asia/Kolkata · IST)
                  </label>
                  <input
                    id="asgn-deadline"
                    type="datetime-local"
                    required
                    value={formDeadline}
                    onChange={(e) => setFormDeadline(e.target.value)}
                    className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3 text-sm font-mono text-[#0B1210] focus:border-[#18794E] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="asgn-size" className="block text-xs font-medium text-[#2A3832]">
                    Max file size (MB)
                  </label>
                  <input
                    id="asgn-size"
                    type="number"
                    min={1}
                    max={100}
                    required
                    value={formMaxSizeMb}
                    onChange={(e) => setFormMaxSizeMb(e.target.value)}
                    className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3 text-sm font-mono text-[#0B1210] focus:border-[#18794E] focus:outline-none"
                  />
                </div>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-[#2A3832]">Accepted file types</legend>
                <div className="flex flex-wrap gap-4 pt-1">
                  <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-[#0B1210] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formAllowPdf}
                      onChange={(e) => setFormAllowPdf(e.target.checked)}
                      className="h-4 w-4 accent-[#18794E]"
                    />
                    <span>PDF documents (.pdf)</span>
                  </label>
                  <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-[#0B1210] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formAllowZip}
                      onChange={(e) => setFormAllowZip(e.target.checked)}
                      className="h-4 w-4 accent-[#18794E]"
                    />
                    <span>ZIP bundles (.zip)</span>
                  </label>
                </div>
              </fieldset>

              <div>
                <label htmlFor="asgn-late" className="block text-xs font-medium text-[#2A3832]">
                  Late-submission policy
                </label>
                <select
                  id="asgn-late"
                  value={formLatePolicy}
                  onChange={(e) => setFormLatePolicy(e.target.value as LatePolicy)}
                  className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3 text-sm text-[#0B1210] focus:border-[#18794E] focus:outline-none"
                >
                  <option value="allow_late">Allow late uploads (labeled Late on receipt)</option>
                  <option value="block_late">Block uploads after deadline</option>
                </select>
              </div>

              {formError && (
                <div role="alert" className="rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] px-3.5 py-2.5 text-xs text-[#9B1C1C]">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" size="md" onClick={() => setEditorOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="md" disabled={formSaving}>
                  {formSaving ? 'Saving…' : editingAssignment ? 'Save changes' : 'Create assignment'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </section>
    );
  }

  // Default Reviewer Screen: Searchable Review Queue with Similarity % Scores
  const statusCounts: Record<QueueStatusFilter, number> = {
    all: queueItems.length,
    submitted: queueItems.filter((i) => i.status === 'submitted').length,
    revision_requested: queueItems.filter((i) => i.status === 'revision_requested').length,
    reviewed: queueItems.filter((i) => i.status === 'reviewed').length,
  };

  const queueTabs: Array<{ id: QueueStatusFilter; label: string }> = [
    { id: 'all', label: `All (${statusCounts.all})` },
    { id: 'submitted', label: `Needs review (${statusCounts.submitted})` },
    { id: 'revision_requested', label: `Revision requested (${statusCounts.revision_requested})` },
    { id: 'reviewed', label: `Reviewed (${statusCounts.reviewed})` },
  ];

  return (
    <section aria-label="Review queue" className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#0B1210]">
            Review Queue
          </h1>
          <p className="mt-1 text-sm text-[#4D5D56]">
            Inspect student coursework, verify automated similarity scores, co-draft feedback, and export grades.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="mint"
            size="md"
            disabled={exportingCsv || !isOnline}
            onClick={() => void handleExportCsv()}
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>{exportingCsv ? 'Exporting CSV…' : 'Export CSV'}</span>
          </Button>
        </div>
      </div>

      {exportNotice && (
        <div
          role={exportNotice.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={cn(
            'rounded-xl border px-4 py-2.5 text-xs font-medium',
            exportNotice.kind === 'error'
              ? 'border-[#F2C6C6] bg-[#FFF5F5] text-[#9B1C1C]'
              : 'border-[#B8E3CD] bg-[#EBF8F1] text-[#115E3C]'
          )}
        >
          {exportNotice.text}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter queue by review status"
          className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[#DCE6E1] bg-[#F3F8F5] p-1"
        >
          {queueTabs.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.id)}
                className={cn(
                  'min-h-[38px] rounded-lg px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums',
                  active
                    ? 'bg-white text-[#0B1210] shadow-xs'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Search & Assignment Filter Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative flex-1">
          <Search
            className="w-4 h-4 text-[#65756F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <label htmlFor="queue-search" className="sr-only">
            Search submissions by student, assignment, or filename
          </label>
          <input
            id="queue-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by student, assignment, or filename…"
            className="w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white pl-10 pr-4 text-sm text-[#0B1210] placeholder:text-[#788881] focus:border-[#18794E] focus:outline-none"
          />
        </div>

        <div className="sm:w-64">
          <label htmlFor="queue-assignment-filter" className="sr-only">
            Filter by assignment
          </label>
          <select
            id="queue-assignment-filter"
            value={assignmentFilter}
            onChange={(e) => setAssignmentFilter(e.target.value)}
            className="w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3 text-sm text-[#0B1210] focus:border-[#18794E] focus:outline-none"
          >
            <option value="all">All assignments</option>
            {assignments.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Queue List / Table */}
      <div className="rounded-2xl border border-[#DCE6E1] bg-white overflow-hidden">
        {filteredQueue.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-[#0B1210]">No submissions match your filters</p>
            <p className="text-xs text-[#54645D]">Clear search text or switch status filter to see all submissions.</p>
          </div>
        ) : (
          <>
            {/* Desktop Table Header */}
            <div className="hidden lg:grid lg:grid-cols-12 gap-4 px-6 py-3 border-b border-[#E6EEEA] bg-[#F8FBF9] text-xs font-medium text-[#54645D]">
              <div className="col-span-4">Assignment &amp; File</div>
              <div className="col-span-2">Student</div>
              <div className="col-span-1">Version</div>
              <div className="col-span-2">Submitted (IST)</div>
              <div className="col-span-1">Similarity</div>
              <div className="col-span-2 text-right">Status</div>
            </div>

            <ul className="divide-y divide-[#EDF3F0]">
              {filteredQueue.map((item) => (
                <li key={item.submissionId}>
                  <button
                    type="button"
                    onClick={() => openSubmission(item.submissionId)}
                    className="w-full px-5 sm:px-6 py-4 text-left hover:bg-[#F7FBF9] transition-colors cursor-pointer grid grid-cols-1 lg:grid-cols-12 gap-2.5 lg:gap-4 lg:items-center"
                  >
                    <div className="lg:col-span-4 min-w-0">
                      <p className="text-sm font-semibold text-[#0B1210] truncate">
                        {item.assignmentTitle}
                      </p>
                      <p className="mt-0.5 text-xs font-mono text-[#54645D] break-all">
                        {item.originalFilename} · {formatBytes(item.fileSizeBytes)}
                      </p>
                    </div>

                    <div className="lg:col-span-2 min-w-0">
                      <p className="text-sm font-medium text-[#0B1210] truncate">{item.studentName}</p>
                      <p className="text-xs text-[#54645D] truncate">{item.studentEmail}</p>
                    </div>

                    <div className="lg:col-span-1 flex items-center gap-2 lg:block">
                      <span className="lg:hidden text-xs text-[#61716A]">Version:</span>
                      <span className="font-mono text-xs font-semibold text-[#0B1210] tabular-nums">
                        v{item.latestVersionNumber}
                      </span>
                    </div>

                    <div className="lg:col-span-2 text-xs font-mono text-[#4D5D56] tabular-nums">
                      <span>{formatDateTimeWithZone(item.submittedAt, item.timezone)}</span>
                      {item.isLate && <span className="ml-1.5 text-[#9A5004] font-sans font-medium">Late</span>}
                    </div>

                    <div className="lg:col-span-1 flex items-center gap-2 lg:block">
                      <span className="lg:hidden text-xs text-[#61716A]">Similarity:</span>
                      <SimilarityScoreInline report={item.similarityReport} />
                    </div>

                    <div className="lg:col-span-2 flex items-center justify-between lg:justify-end gap-2">
                      <div className="flex flex-col lg:items-end gap-0.5">
                        <StatusText status={item.status as SubmissionStatus} />
                        {item.latestGrade && (
                          <span className="font-mono text-[11px] font-medium text-[#115E3C] tabular-nums">
                            Grade: {item.latestGrade}
                          </span>
                        )}
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#6B7B74] shrink-0" aria-hidden="true" />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
