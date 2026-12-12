import { useMemo, useState } from 'react';
import { ArrowLeft, ChevronRight, Clock, FileText } from 'lucide-react';
import { Button, StatusText, cn } from './ui/primitives';
import { AssignmentDetailWorkspace } from './AssignmentDetailWorkspace';
import type { StudentAssignmentItem, SubmissionRecord } from '../types/reviewDesk';
import type { AuthRequestContext } from '../lib/apiClient';
import {
  computeAssignmentSummary,
  formatBytes,
  formatDateTimeWithZone,
  matchesStudentAssignmentFilter,
  type AssignmentFilter,
} from '../lib/submissionRules';

interface StudentPortalProps {
  view: 'student_assignments' | 'student_submissions';
  items: StudentAssignmentItem[];
  loading: boolean;
  error: string | null;
  authCtx: AuthRequestContext;
  isOnline: boolean;
  selectedAssignmentId: string | null;
  onSelectAssignment: (assignmentId: string | null) => void;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}

export function StudentPortal({
  view,
  items,
  loading,
  error,
  authCtx,
  isOnline,
  selectedAssignmentId,
  onSelectAssignment,
  onRefresh,
  onBusyChange,
}: StudentPortalProps) {
  const [filter, setFilter] = useState<AssignmentFilter>('all');

  const summary = useMemo(() => computeAssignmentSummary(items), [items]);
  const filteredItems = useMemo(
    () => items.filter((item) => matchesStudentAssignmentFilter(item.status, filter)),
    [items, filter]
  );

  const selectedItem = useMemo(
    () => items.find((i) => i.assignment.id === selectedAssignmentId) ?? null,
    [items, selectedAssignmentId]
  );

  const allVersions = useMemo(() => {
    return items
      .flatMap((item) =>
        (item.submission?.versions ?? []).map((version) => ({
          assignment: item.assignment,
          submissionStatus: item.status,
          version,
        }))
      )
      .sort((a, b) => Date.parse(b.version.submittedAt) - Date.parse(a.version.submittedAt));
  }, [items]);

  if (loading && items.length === 0) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading assignments">
        <div className="h-8 w-48 rounded-lg bg-[#EBF3EF] animate-pulse" />
        <div className="rounded-2xl border border-[#E2EAE6] bg-white divide-y divide-[#EDF3F0]">
          {[1, 2, 3].map((k) => (
            <div key={k} className="p-5 space-y-2.5">
              <div className="h-4 w-32 rounded bg-[#EEF5F1] animate-pulse" />
              <div className="h-5 w-72 max-w-full rounded bg-[#E6EFEA] animate-pulse" />
              <div className="h-3.5 w-52 rounded bg-[#F1F6F3] animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="rounded-2xl border border-[#F2C6C6] bg-[#FFF5F5] p-6 space-y-3">
        <h2 className="text-base font-semibold text-[#9B1C1C]">Could not load your coursework</h2>
        <p className="text-sm text-[#7F1D1D]">{error}</p>
        <Button variant="secondary" size="sm" onClick={onRefresh}>
          Retry
        </Button>
      </div>
    );
  }

  // Detail screen for a selected assignment
  if (selectedItem) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onSelectAssignment(null)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full px-3 py-2 text-sm font-medium text-[#3D4C46] hover:bg-[#EAF5EF] hover:text-[#0B1210] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to My Assignments</span>
          </button>
        </div>

        <AssignmentDetailWorkspace
          assignment={selectedItem.assignment}
          submission={selectedItem.submission}
          authCtx={authCtx}
          isOnline={isOnline}
          onSubmissionConfirmed={(_updated?: SubmissionRecord) => {
            onRefresh();
          }}
          onBusyChange={onBusyChange}
        />
      </div>
    );
  }

  if (view === 'student_submissions') {
    return (
      <section aria-label="My submissions" className="space-y-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#0B1210]">
            My Submissions
          </h1>
          <p className="mt-1 text-sm text-[#4D5D56]">
            Every confirmed upload version, server receipt, and reviewer outcome across your courses.
          </p>
        </div>

        <div className="rounded-2xl border border-[#DCE6E1] bg-white overflow-hidden">
          {allVersions.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-[#0B1210]">No submissions recorded yet</p>
              <p className="text-sm text-[#54645D]">
                Open an assignment under My Assignments to upload Version 1.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#EDF3F0]">
              {allVersions.map(({ assignment, version }) => {
                const latestDec = version.decisions[version.decisions.length - 1];
                return (
                  <li key={version.id}>
                    <button
                      type="button"
                      onClick={() => onSelectAssignment(assignment.id)}
                      className="w-full p-5 text-left hover:bg-[#F7FBF9] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
                          <span className="font-medium text-[#115E3C]">{assignment.courseCode}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-semibold text-[#0B1210]">v{version.versionNumber}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{version.receiptCode}</span>
                        </div>
                        <p className="text-[15px] font-semibold text-[#0B1210]">{assignment.title}</p>
                        <p className="text-xs text-[#4D5D56] break-all font-mono tabular-nums">
                          {version.originalFilename} · {formatBytes(version.fileSizeBytes)} ·{' '}
                          {formatDateTimeWithZone(version.submittedAt, assignment.timezone)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <StatusText
                          status={
                            latestDec
                              ? latestDec.decision
                              : 'submitted'
                          }
                        />
                        <ChevronRight className="w-4 h-4 text-[#6B7B74]" aria-hidden="true" />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    );
  }

  // Default Student Landing: My Assignments
  const filterButtons: Array<{ id: AssignmentFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: summary.total },
    { id: 'action_needed', label: 'Action needed', count: summary.actionNeeded },
    { id: 'submitted', label: 'Submitted', count: summary.submitted },
    { id: 'reviewed', label: 'Reviewed', count: summary.reviewed },
  ];

  return (
    <section aria-label="My assignments" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#0B1210]">
            My Assignments
          </h1>
          <p className="mt-1 text-sm text-[#4D5D56]">
            Track deadlines, upload new versions, and read reviewer feedback.
          </p>
        </div>

        {/* Interactive filter bar */}
        <div
          role="tablist"
          aria-label="Filter assignments by status"
          className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[#DCE6E1] bg-[#F3F8F5] p-1"
        >
          {filterButtons.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  'min-h-[38px] rounded-lg px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums',
                  active
                    ? 'bg-white text-[#0B1210] shadow-xs'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                {tab.label} ({tab.count})
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-2xl border border-[#DCE6E1] bg-white overflow-hidden">
        {filteredItems.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-[#0B1210]">No assignments match this filter</p>
            <p className="text-xs text-[#54645D]">Switch back to All to see your complete coursework list.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[#EDF3F0]">
            {filteredItems.map((item) => (
              <li key={item.assignment.id}>
                <button
                  type="button"
                  onClick={() => onSelectAssignment(item.assignment.id)}
                  className="w-full p-5 sm:px-6 text-left hover:bg-[#F7FBF9] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
                      <span className="font-medium text-[#115E3C]">{item.assignment.courseCode}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.assignment.courseTitle}</span>
                    </div>

                    <h2 className="text-base sm:text-[17px] font-semibold text-[#0B1210] leading-snug">
                      {item.assignment.title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#54645D] font-mono tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Due {formatDateTimeWithZone(item.assignment.deadlineAt, item.assignment.timezone)}
                      </span>
                      {item.latestVersion && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 break-all">
                            <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            v{item.latestVersion.versionNumber}: {item.latestVersion.originalFilename}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <StatusText status={item.status} />
                    <ChevronRight className="w-4 h-4 text-[#6B7B74]" aria-hidden="true" />
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
