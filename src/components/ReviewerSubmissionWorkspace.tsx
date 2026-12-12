import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  FileCode2,
  FileText,
  Radio,
  Users,
  WifiOff,
} from 'lucide-react';
import { Button, StatusText, Tabs, TabsContent, TabsList, TabsTrigger, cn } from './ui/primitives';
import { SimilarityPanel, SimilarityScoreInline } from './SimilarityPanel';
import {
  fetchSignedFileUrl,
  fetchSubmissionDetail,
  publishReviewDecisionApi,
  rerunSimilarityCheckApi,
  saveReviewerDraft,
  type AppMode,
  type AuthRequestContext,
} from '../lib/apiClient';
import { useReviewCollaboration } from '../lib/useReviewCollaboration';
import {
  checkStaleVersionReview,
  formatBytes,
  formatDateTimeWithZone,
  validateReviewDecision,
} from '../lib/submissionRules';
import type {
  Assignment,
  DraftSyncPayload,
  ReviewDecisionType,
  SimilarityReport,
  SubmissionRecord,
  UserProfile,
} from '../types/reviewDesk';

// Lazy-load PDF preview strictly when a PDF submission is opened
const LazyPdfPreview = lazy(() => import('./LazyPdfPreview'));

interface ReviewerSubmissionWorkspaceProps {
  submissionId: string;
  actor: UserProfile;
  mode: AppMode;
  authCtx: AuthRequestContext;
  isOnline: boolean;
  onBackToQueue: () => void;
  onQueueNeedsRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}

export function ReviewerSubmissionWorkspace({
  submissionId,
  actor,
  mode,
  authCtx,
  isOnline,
  onBackToQueue,
  onQueueNeedsRefresh,
  onBusyChange,
}: ReviewerSubmissionWorkspaceProps) {
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [submission, setSubmission] = useState<SubmissionRecord | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [draftsByVersion, setDraftsByVersion] = useState<Record<string, string>>({});
  const [gradesByVersion, setGradesByVersion] = useState<Record<string, string>>({});
  const [draftMetaByVersion, setDraftMetaByVersion] = useState<
    Record<string, { updatedByName: string; updatedAt: string }>
  >({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [workTab, setWorkTab] = useState<'file' | 'similarity'>('file');
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionSuccess, setDecisionSuccess] = useState<string | null>(null);
  const [submittingDecision, setSubmittingDecision] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [rerunningSim, setRerunningSim] = useState(false);
  const [newVersionNotice, setNewVersionNotice] = useState<{ versionNumber: number; versionId: string } | null>(null);
  const [savingDraftState, setSavingDraftState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadDetail = useCallback(async (preserveSelection = false) => {
    setLoadError(null);
    if (!preserveSelection) setLoading(true);
    try {
      const data = await fetchSubmissionDetail(authCtx, submissionId);
      setAssignment(data.assignment);
      setSubmission(data.submission);

      setDraftsByVersion((prev) => {
        const merged = { ...prev };
        for (const [verId, d] of Object.entries(data.drafts)) {
          if (!(verId in merged) || merged[verId] === '') {
            merged[verId] = d.draftText;
          }
        }
        return merged;
      });
      setDraftMetaByVersion((prev) => {
        const merged = { ...prev };
        for (const [verId, d] of Object.entries(data.drafts)) {
          merged[verId] = { updatedByName: d.updatedByName, updatedAt: d.updatedAt };
        }
        return merged;
      });

      setSelectedVersionId((prev) => {
        if (preserveSelection && prev && data.submission.versions.some((v) => v.id === prev)) {
          return prev;
        }
        const latest = data.submission.versions[data.submission.versions.length - 1];
        return latest?.id ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load submission.');
    } finally {
      setLoading(false);
    }
  }, [authCtx, submissionId]);

  useEffect(() => {
    void loadDetail(false);
  }, [loadDetail]);

  const sortedVersions = useMemo(
    () => [...(submission?.versions ?? [])].sort((a, b) => b.versionNumber - a.versionNumber),
    [submission]
  );

  const activeVersion = useMemo(
    () => sortedVersions.find((v) => v.id === selectedVersionId) ?? sortedVersions[0] ?? null,
    [sortedVersions, selectedVersionId]
  );

  const activeDraftText = activeVersion ? draftsByVersion[activeVersion.id] ?? '' : '';
  const activeGradeText = activeVersion ? gradesByVersion[activeVersion.id] ?? '' : '';
  const activeDraftMeta = activeVersion ? draftMetaByVersion[activeVersion.id] : undefined;

  useEffect(() => {
    onBusyChange(activeDraftText.trim().length > 0 || submittingDecision);
    return () => onBusyChange(false);
  }, [activeDraftText, submittingDecision, onBusyChange]);

  // Real-time collaboration via Supabase Realtime or WebSocket room
  const handleRemoteDraftUpdate = useCallback((payload: DraftSyncPayload) => {
    setDraftsByVersion((prev) => ({
      ...prev,
      [payload.submissionVersionId]: payload.draftText,
    }));
    setDraftMetaByVersion((prev) => ({
      ...prev,
      [payload.submissionVersionId]: {
        updatedByName: payload.updatedByName,
        updatedAt: payload.updatedAt,
      },
    }));
  }, []);

  const handleNewVersionArrived = useCallback(
    (info: { submissionId: string; versionNumber: number; versionId: string }) => {
      if (info.submissionId !== submissionId) return;
      // Preserve reviewer's open draft & notify without silently switching versions
      setNewVersionNotice({ versionNumber: info.versionNumber, versionId: info.versionId });
      void loadDetail(true);
      onQueueNeedsRefresh();
    },
    [submissionId, loadDetail, onQueueNeedsRefresh]
  );

  const handleSimilarityUpdated = useCallback(
    (info: { submissionId: string; submissionVersionId: string; report: SimilarityReport }) => {
      if (info.submissionId !== submissionId) return;
      setSubmission((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          versions: prev.versions.map((v) =>
            v.id === info.submissionVersionId ? { ...v, similarityReport: info.report } : v
          ),
        };
      });
      setRerunningSim(false);
      onQueueNeedsRefresh();
    },
    [submissionId, onQueueNeedsRefresh]
  );

  const { otherCollaborators, connectionState, setActivity, broadcastDraft } = useReviewCollaboration({
    mode,
    actor,
    submissionId,
    versionId: activeVersion?.id ?? null,
    onRemoteDraftUpdate: handleRemoteDraftUpdate,
    onNewVersionArrived: handleNewVersionArrived,
    onSimilarityUpdated: handleSimilarityUpdated,
  });

  const handleDraftChange = (nextText: string) => {
    if (!activeVersion) return;
    const versionId = activeVersion.id;
    setDecisionError(null);
    setDraftsByVersion((prev) => ({ ...prev, [versionId]: nextText }));
    setActivity('drafting');
    broadcastDraft(nextText);

    if (typingIdleRef.current) clearTimeout(typingIdleRef.current);
    typingIdleRef.current = setTimeout(() => setActivity('viewing'), 3000);

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSavingDraftState('saving');
    saveTimerRef.current = setTimeout(async () => {
      if (!isOnline) {
        setSavingDraftState('idle');
        return;
      }
      try {
        const res = await saveReviewerDraft(authCtx, versionId, nextText);
        setDraftMetaByVersion((prev) => ({
          ...prev,
          [versionId]: {
            updatedByName: res.draft.updatedByName,
            updatedAt: res.draft.updatedAt,
          },
        }));
        setSavingDraftState('saved');
      } catch {
        setSavingDraftState('idle');
      }
    }, 550);
  };

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (typingIdleRef.current) clearTimeout(typingIdleRef.current);
    };
  }, []);

  const handleDownloadActiveFile = async () => {
    if (!activeVersion) return;
    setDownloading(true);
    try {
      const signed = await fetchSignedFileUrl(authCtx, activeVersion.id, 'download');
      const a = document.createElement('a');
      a.href = signed.url;
      a.download = signed.filename;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : 'Unable to download file.');
    } finally {
      setDownloading(false);
    }
  };

  const handleRerunSimilarity = async () => {
    if (!activeVersion || !isOnline) return;
    setRerunningSim(true);
    try {
      const res = await rerunSimilarityCheckApi(authCtx, activeVersion.id);
      setSubmission((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          versions: prev.versions.map((v) =>
            v.id === activeVersion.id ? { ...v, similarityReport: res.report } : v
          ),
        };
      });
    } catch (err) {
      setRerunningSim(false);
      setDecisionError(err instanceof Error ? err.message : 'Unable to re-run similarity check.');
    }
  };

  const handlePublishDecision = async (decision: ReviewDecisionType) => {
    if (!activeVersion || !submission) return;
    setDecisionError(null);
    setDecisionSuccess(null);

    if (!isOnline) {
      setDecisionError('You are offline. Reconnect to publish your review—your draft is safely kept.');
      return;
    }

    const stale = checkStaleVersionReview(activeVersion.versionNumber, submission.latestVersionNumber);
    if (stale.isStale) {
      setDecisionError(stale.message ?? 'A newer version exists. Open the latest version first.');
      return;
    }

    const validation = validateReviewDecision(decision, activeDraftText);
    if (!validation.valid) {
      setDecisionError(validation.error ?? 'Feedback is required.');
      return;
    }

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSavingDraftState('idle');
    setSubmittingDecision(true);
    try {
      const result = await publishReviewDecisionApi(authCtx, activeVersion.id, {
        decision,
        grade: activeGradeText.trim() || null,
        feedback: activeDraftText,
        expectedLatestVersionNumber: submission.latestVersionNumber,
      });

      if (result.submission) {
        setSubmission(result.submission);
      } else {
        await loadDetail(true);
      }

      setDraftsByVersion((prev) => ({ ...prev, [activeVersion.id]: '' }));
      setGradesByVersion((prev) => ({ ...prev, [activeVersion.id]: '' }));
      setDraftMetaByVersion((prev) => {
        const next = { ...prev };
        delete next[activeVersion.id];
        return next;
      });
      setSavingDraftState('idle');
      setDecisionSuccess(
        decision === 'revision_requested'
          ? `Revision requested for Version ${activeVersion.versionNumber}. Student can now submit Version ${activeVersion.versionNumber + 1}.`
          : `Version ${activeVersion.versionNumber} marked as reviewed.`
      );
      onQueueNeedsRefresh();
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : 'Could not publish review.');
      await loadDetail(true);
    } finally {
      setSubmittingDecision(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-9 w-40 rounded-full bg-[#EBF3EF] animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 h-[520px] rounded-2xl border border-[#DCE6E1] bg-white animate-pulse" />
          <div className="lg:col-span-4 h-[520px] rounded-2xl border border-[#DCE6E1] bg-white animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError || !submission || !assignment || !activeVersion) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBackToQueue}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full px-3 py-2 text-sm font-medium text-[#3D4C46] hover:bg-[#EAF5EF] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to queue</span>
        </button>
        <div role="alert" className="rounded-2xl border border-[#F2C6C6] bg-[#FFF5F5] p-6 text-sm text-[#9B1C1C]">
          {loadError || 'Submission could not be loaded.'}
        </div>
      </div>
    );
  }

  const staleCheck = checkStaleVersionReview(
    activeVersion.versionNumber,
    submission.latestVersionNumber
  );

  return (
    <div className="space-y-4">
      {/* Top Bar: Back to queue + Submission Context + Live Collaboration Presence */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E3EBE7]">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToQueue}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#DCE6E1] bg-white px-4 py-2 text-sm font-medium text-[#0B1210] hover:bg-[#F3FAF6] transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to queue</span>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
              <span className="font-medium text-[#115E3C]">{assignment.courseCode}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate max-w-[260px] sm:max-w-none">{assignment.title}</span>
            </div>
            <h1 className="text-base sm:text-lg font-semibold text-[#0B1210] tracking-tight">
              {submission.studentName} ·{' '}
              <span className="font-mono text-sm font-semibold">v{activeVersion.versionNumber}</span>
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <StatusText status={submission.status} />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={downloading}
            onClick={() => void handleDownloadActiveFile()}
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{downloading ? 'Preparing…' : 'Download'}</span>
          </Button>
        </div>
      </div>

      {/* Real-time Collaboration Presence Strip (Supabase Realtime / WebSocket Channel) */}
      <section
        aria-label="Live reviewer collaboration"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE6E1] bg-[#F8FBF9] px-4 py-2.5 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#115E3C]">
            <Radio className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              {mode === 'supabase' ? 'Supabase Realtime' : 'Live review room'} · v{activeVersion.versionNumber}
            </span>
          </span>
          <span aria-hidden="true" className="text-[#B8C7C0]">|</span>
          {otherCollaborators.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2" aria-live="polite">
              {otherCollaborators.map((collab) => (
                <span
                  key={collab.userId}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#CBE9D9] px-2.5 py-0.5 text-[#0B1210]"
                >
                  <span
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                    style={{ backgroundColor: collab.color }}
                  >
                    {collab.initials}
                  </span>
                  <span className="font-medium">{collab.fullName}</span>
                  <span className="text-[#4D5D56]">
                    {collab.activity === 'drafting' ? 'is drafting feedback…' : 'is viewing'}
                  </span>
                </span>
              ))}
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[#54645D]">
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                Only you are in this version room ({connectionState === 'connected' ? 'live sync ready' : connectionState}).
                {mode === 'demo' && ' Open a second tab as Dr. Kabir Rao to test live co-drafting.'}
              </span>
            </span>
          )}
        </div>
      </section>

      {/* Stale-Version Alert (if newer version arrived while reviewing an earlier version) */}
      {(staleCheck.isStale || newVersionNotice) && (
        <div
          role="alert"
          className="rounded-xl border border-[#F2D28B] bg-[#FEF9EC] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-sm text-[#7D4B16]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#9A5004]" aria-hidden="true" />
            <div>
              <p className="font-semibold text-[#9A5004]">
                Viewing Version {activeVersion.versionNumber} — Version {submission.latestVersionNumber} is now the latest submission
              </p>
              <p className="mt-0.5 text-xs">
                Your draft for Version {activeVersion.versionNumber} is preserved. Open Version {submission.latestVersionNumber} to publish a decision without overwriting newer work.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="amber"
            size="sm"
            onClick={() => {
              const latest = sortedVersions[0];
              if (latest) setSelectedVersionId(latest.id);
              setNewVersionNotice(null);
            }}
          >
            Open Version {submission.latestVersionNumber}
          </Button>
        </div>
      )}

      {/* Desktop 12-col Split: Work Canvas (8 cols) + Review & Collaboration Sidebar (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left/Main Panel: Submitted Work + Automated Similarity Analysis */}
        <div className="lg:col-span-8 rounded-2xl border border-[#DCE6E1] bg-white p-5 sm:p-6 space-y-5">
          <Tabs value={workTab} onValueChange={(v) => setWorkTab(v as 'file' | 'similarity')}>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E8EFEA]">
              <TabsList aria-label="Submitted work views">
                <TabsTrigger value="file">
                  {activeVersion.fileExt === 'pdf' ? 'Submitted PDF' : 'Submitted ZIP'}
                </TabsTrigger>
                <TabsTrigger value="similarity" className="gap-2">
                  <span>Similarity check</span>
                  <SimilarityScoreInline report={activeVersion.similarityReport} />
                </TabsTrigger>
              </TabsList>

              <div className="text-xs font-mono text-[#54645D] tabular-nums">
                Receipt {activeVersion.receiptCode} · {activeVersion.isLate ? 'Late' : 'On time'}
              </div>
            </div>

            <TabsContent value="file" className="mt-4 focus-visible:outline-none">
              {activeVersion.fileExt === 'pdf' ? (
                <Suspense
                  fallback={
                    <div className="min-h-[420px] rounded-xl border border-[#E2EAE6] bg-[#F8FBF9] flex items-center justify-center text-sm text-[#54645D]">
                      Loading PDF viewer…
                    </div>
                  }
                >
                  <LazyPdfPreview
                    version={activeVersion}
                    authCtx={authCtx}
                    onDownload={() => void handleDownloadActiveFile()}
                  />
                </Suspense>
              ) : (
                /* Polished ZIP Inspection Screen */
                <div className="space-y-5">
                  <div className="rounded-xl border border-[#DCE6E1] bg-[#F8FBF9] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#115E3C]">
                        <Archive className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#0B1210] break-all">
                          {activeVersion.originalFilename}
                        </p>
                        <p className="mt-1 text-xs text-[#4D5D56] font-mono tabular-nums">
                          Version {activeVersion.versionNumber} · {formatBytes(activeVersion.fileSizeBytes)} ·{' '}
                          {formatDateTimeWithZone(activeVersion.submittedAt, assignment.timezone)}
                        </p>
                        <p className="mt-1 text-xs text-[#54645D] font-mono">
                          SHA-256: {activeVersion.sha256Checksum.slice(0, 16)}…
                        </p>
                      </div>
                    </div>

                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      disabled={downloading}
                      onClick={() => void handleDownloadActiveFile()}
                    >
                      <Download className="w-4 h-4" aria-hidden="true" />
                      <span>{downloading ? 'Preparing…' : 'Download ZIP'}</span>
                    </Button>
                  </div>

                  {/* Archive File Listing */}
                  {activeVersion.archiveEntries && activeVersion.archiveEntries.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-[#4D5D56]">
                        Archive contents ({activeVersion.archiveEntries.length} files)
                      </h3>
                      <ul className="rounded-xl border border-[#DCE6E1] divide-y divide-[#EDF3F0] bg-white">
                        {activeVersion.archiveEntries.map((entry) => (
                          <li
                            key={entry.path}
                            className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                          >
                            <span className="inline-flex items-center gap-2 font-mono text-[#0B1210] break-all min-w-0">
                              {entry.isText ? (
                                <FileCode2 className="w-3.5 h-3.5 text-[#115E3C] shrink-0" aria-hidden="true" />
                              ) : (
                                <FileText className="w-3.5 h-3.5 text-[#6B7B74] shrink-0" aria-hidden="true" />
                              )}
                              <span>{entry.path}</span>
                            </span>
                            <span className="font-mono text-[#54645D] tabular-nums shrink-0">
                              {formatBytes(entry.sizeBytes)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeVersion.previewTextExcerpt && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-[#4D5D56]">Source excerpt preview</h3>
                      <pre className="rounded-xl border border-[#DCE6E1] bg-[#F9FCFA] p-4 text-xs leading-relaxed text-[#1B2722] font-mono overflow-x-auto max-h-[360px]">
                        {activeVersion.previewTextExcerpt}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            <TabsContent value="similarity" className="mt-4 focus-visible:outline-none">
              <SimilarityPanel
                report={activeVersion.similarityReport}
                timezone={assignment.timezone}
                rerunning={rerunningSim}
                onRerun={() => void handleRerunSimilarity()}
              />
            </TabsContent>
          </Tabs>
        </div>

        {/* Right Side Panel: Version History, Previous Feedback, Private Collaborative Draft & Actions */}
        <aside className="lg:col-span-4 space-y-5">
          {/* Private Collaborative Feedback Draft & Review Actions */}
          <section
            aria-label="Feedback draft and decision"
            className="rounded-2xl border border-[#DCE6E1] bg-white p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#0B1210]">
                Feedback for Version {activeVersion.versionNumber}
              </h2>
              <span className="text-[11px] text-[#54645D]">
                {savingDraftState === 'saving'
                  ? 'Syncing draft…'
                  : activeDraftMeta
                    ? `Saved by ${activeDraftMeta.updatedByName}`
                    : 'Private draft'}
              </span>
            </div>

            <div>
              <label htmlFor="reviewer-feedback-draft" className="sr-only">
                Feedback for Version {activeVersion.versionNumber}
              </label>
              <textarea
                id="reviewer-feedback-draft"
                rows={6}
                value={activeDraftText}
                onChange={(e) => handleDraftChange(e.target.value)}
                onFocus={() => setActivity('drafting')}
                onBlur={() => setActivity('viewing')}
                placeholder="Write clear, actionable feedback for this version. Drafts stay private to course reviewers until you publish."
                className="w-full rounded-xl border border-[#CFDCD5] bg-white px-3.5 py-3 text-sm leading-relaxed text-[#0B1210] placeholder:text-[#788881] focus:border-[#18794E] focus:outline-none"
              />
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#5A6B64]">
                <span>Required when requesting a revision</span>
                <span className="font-mono tabular-nums">{activeDraftText.trim().length} chars</span>
              </div>
            </div>

            <div>
              <label htmlFor="reviewer-grade-input" className="block text-xs font-medium text-[#2A3832]">
                Grade / Score <span className="font-normal text-[#61716A]">(optional · included in CSV export)</span>
              </label>
              <input
                id="reviewer-grade-input"
                type="text"
                maxLength={32}
                value={activeGradeText}
                onChange={(e) => {
                  if (!activeVersion) return;
                  setGradesByVersion((prev) => ({ ...prev, [activeVersion.id]: e.target.value }));
                }}
                placeholder="e.g. 94/100 or A+"
                className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3.5 text-sm font-mono text-[#0B1210] placeholder:font-sans placeholder:text-[#788881] focus:border-[#18794E] focus:outline-none"
              />
            </div>

            {!isOnline && (
              <div className="flex items-center gap-2 rounded-xl border border-[#F2D28B] bg-[#FEF9EC] px-3 py-2 text-xs text-[#9A5004]">
                <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Offline — draft preserved locally until you reconnect.</span>
              </div>
            )}

            {decisionError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] px-3.5 py-2.5 text-xs text-[#9B1C1C]"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{decisionError}</span>
              </div>
            )}

            {decisionSuccess && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-start gap-2 rounded-xl border border-[#B8E3CD] bg-[#EBF8F1] px-3.5 py-2.5 text-xs text-[#115E3C]"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{decisionSuccess}</span>
              </div>
            )}

            <div className="flex flex-col gap-2.5 pt-1">
              <Button
                type="button"
                variant="primary"
                size="md"
                className="w-full"
                disabled={submittingDecision || staleCheck.isStale || !isOnline}
                onClick={() => void handlePublishDecision('reviewed')}
              >
                {submittingDecision ? 'Publishing…' : 'Mark reviewed'}
              </Button>
              <Button
                type="button"
                variant="amber"
                size="md"
                className="w-full"
                disabled={submittingDecision || staleCheck.isStale || !isOnline}
                onClick={() => void handlePublishDecision('revision_requested')}
              >
                Request revision
              </Button>
            </div>
          </section>

          {/* Version History & Published Feedback */}
          <section
            aria-label="Version history"
            className="rounded-2xl border border-[#DCE6E1] bg-white p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold text-[#0B1210]">
              Version history ({sortedVersions.length})
            </h2>

            <ul className="space-y-2">
              {sortedVersions.map((ver) => {
                const isSelected = ver.id === activeVersion.id;
                const isLatest = ver.versionNumber === submission.latestVersionNumber;
                return (
                  <li key={ver.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedVersionId(ver.id);
                        setDecisionError(null);
                        setDecisionSuccess(null);
                      }}
                      className={cn(
                        'w-full rounded-xl border p-3 text-left transition-colors cursor-pointer space-y-1',
                        isSelected
                          ? 'border-[#B8E3CD] bg-[#E8F7EF]'
                          : 'border-[#E6EEEA] bg-white hover:bg-[#F7FBF9]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-semibold text-[#0B1210]">
                          Version {ver.versionNumber} {isLatest ? '(Latest)' : ''}
                        </span>
                        <SimilarityScoreInline report={ver.similarityReport} />
                      </div>
                      <p className="text-xs font-medium text-[#2A3832] break-all">
                        {ver.originalFilename}
                      </p>
                      <p className="text-[11px] font-mono text-[#54645D] tabular-nums flex items-center gap-1">
                        <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>{formatDateTimeWithZone(ver.submittedAt, assignment.timezone)}</span>
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Previous Published Decisions */}
            {sortedVersions.some((v) => v.decisions.length > 0) && (
              <div className="pt-3 border-t border-[#E8EFEA] space-y-2.5">
                <h3 className="text-xs font-semibold text-[#4D5D56]">Published feedback</h3>
                {sortedVersions.flatMap((v) => v.decisions).map((dec) => (
                  <div
                    key={dec.id}
                    className={cn(
                      'rounded-xl border p-3 text-xs space-y-1',
                      dec.decision === 'revision_requested'
                        ? 'border-[#F2D28B] bg-[#FEF9EC]'
                        : 'border-[#CBE9D9] bg-[#F3FBF7]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 font-medium">
                      <span
                        className={
                          dec.decision === 'revision_requested' ? 'text-[#9A5004]' : 'text-[#115E3C]'
                        }
                      >
                        {dec.decision === 'revision_requested'
                          ? `Revision requested · v${dec.versionNumber}`
                          : `Reviewed · v${dec.versionNumber}`}
                      </span>
                      <span className="text-[#54645D] text-[11px] truncate max-w-[140px]">
                        {dec.reviewerName}
                      </span>
                    </div>
                    {dec.grade && (
                      <p className="font-mono text-[11px] font-semibold text-[#0B1210]">
                        Grade: {dec.grade}
                      </p>
                    )}
                    <p className="text-[#1F2C27] leading-relaxed">{dec.feedback}</p>
                    <p className="font-mono text-[10px] text-[#61716A] tabular-nums">
                      {formatDateTimeWithZone(dec.publishedAt, assignment.timezone)}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
