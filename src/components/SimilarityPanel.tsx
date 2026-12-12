import { AlertTriangle, CheckCircle2, ExternalLink, FileCode2, RefreshCw, ShieldAlert } from 'lucide-react';
import { Button, cn } from './ui/primitives';
import { getSimilaritySeverity } from '../lib/similarity';
import { formatDateTimeWithZone } from '../lib/submissionRules';
import type { SimilarityReport } from '../types/reviewDesk';

interface SimilarityPanelProps {
  report: SimilarityReport | null | undefined;
  timezone: string;
  rerunning: boolean;
  onRerun: () => void;
}

export function SimilarityScoreInline({ report }: { report: SimilarityReport | null | undefined }) {
  if (!report || report.status === 'pending' || report.status === 'running') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#54645D] tabular-nums whitespace-nowrap">
        <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
        Checking…
      </span>
    );
  }
  if (report.status === 'failed') {
    return <span className="text-xs font-medium text-[#9B1C1C] whitespace-nowrap">Check failed</span>;
  }

  const sev = getSimilaritySeverity(report.overallScorePercent);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-mono font-medium tabular-nums whitespace-nowrap',
        sev.level === 'high' && 'text-[#9B1C1C]',
        sev.level === 'moderate' && 'text-[#9A5004]',
        sev.level === 'low' && 'text-[#115E3C]'
      )}
    >
      <span>{Math.round(report.overallScorePercent)}%</span>
      <span className="font-sans font-normal text-[#54645D]">
        {sev.level === 'high' ? 'High' : sev.level === 'moderate' ? 'Moderate' : 'Low'}
      </span>
    </span>
  );
}

export function SimilarityPanel({ report, timezone, rerunning, onRerun }: SimilarityPanelProps) {
  if (!report || report.status === 'pending' || report.status === 'running') {
    return (
      <div className="rounded-xl border border-[#DCE6E1] bg-[#F8FBF9] p-6 space-y-2">
        <div className="flex items-center gap-2 text-sm font-medium text-[#0B1210]">
          <RefreshCw className="w-4 h-4 text-[#18794E] animate-spin" aria-hidden="true" />
          <span>Running automated similarity scan…</span>
        </div>
        <p className="text-xs text-[#54645D]">
          Comparing extracted text and source code against previous course submissions and public web repositories. Results update automatically.
        </p>
      </div>
    );
  }

  const severity = getSimilaritySeverity(report.overallScorePercent);

  return (
    <div className="space-y-5">
      {/* Score Summary Strip */}
      <div className="rounded-xl border border-[#DCE6E1] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-[#54645D]">Automated similarity score</p>
            <div className="mt-1 flex items-baseline gap-2.5">
              <span
                className={cn(
                  'text-3xl font-semibold font-mono tabular-nums tracking-tight',
                  severity.level === 'high' && 'text-[#9B1C1C]',
                  severity.level === 'moderate' && 'text-[#9A5004]',
                  severity.level === 'low' && 'text-[#115E3C]'
                )}
              >
                {report.overallScorePercent.toFixed(1)}%
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[#3D4C46]">
                {severity.level === 'high' ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-[#9B1C1C]" aria-hidden="true" />
                ) : severity.level === 'moderate' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-[#9A5004]" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#115E3C]" aria-hidden="true" />
                )}
                {severity.label}
              </span>
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={rerunning}
            onClick={onRerun}
          >
            <RefreshCw className={cn('w-3.5 h-3.5', rerunning && 'animate-spin')} aria-hidden="true" />
            <span>{rerunning ? 'Scanning…' : 'Re-run check'}</span>
          </Button>
        </div>

        <dl className="mt-4 pt-4 border-t border-[#EDF3F0] grid grid-cols-3 gap-4 text-xs">
          <div>
            <dt className="text-[#61716A]">Previous submissions</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[#0B1210] tabular-nums">
              {report.peerScorePercent.toFixed(1)}%
            </dd>
          </div>
          <div>
            <dt className="text-[#61716A]">Public repositories</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[#0B1210] tabular-nums">
              {report.publicRepoScorePercent.toFixed(1)}%
            </dd>
          </div>
          <div>
            <dt className="text-[#61716A]">Files analyzed</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[#0B1210] tabular-nums">
              {report.filesAnalyzed}
            </dd>
          </div>
        </dl>

        {report.completedAt && (
          <p className="mt-3 text-[11px] text-[#61716A] font-mono tabular-nums">
            Completed {formatDateTimeWithZone(report.completedAt, timezone)}
          </p>
        )}
      </div>

      {/* Matched Sources Breakdown */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-[#0B1210]">
          Matched sources ({report.matchedSources.length})
        </h3>

        {report.matchedSources.length === 0 ? (
          <div className="rounded-xl border border-[#DCE6E1] bg-[#F8FBF9] p-5 text-sm text-[#4D5D56]">
            No significant n-gram code or prose overlap detected against peer submissions or indexed public repositories.
          </div>
        ) : (
          <ul className="space-y-3">
            {report.matchedSources.map((src) => (
              <li
                key={src.id}
                className="rounded-xl border border-[#DCE6E1] bg-white p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#54645D]">
                      <span className="font-medium text-[#115E3C]">
                        {src.sourceType === 'previous_submission'
                          ? 'Previous course submission'
                          : 'Public repository'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono break-all">{src.matchedFile}</span>
                    </div>
                    <p className="mt-1 text-sm font-semibold text-[#0B1210] flex items-center gap-1.5">
                      <span>{src.sourceLabel}</span>
                      {src.sourceUrl && (
                        <a
                          href={src.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${src.sourceLabel}`}
                          className="text-[#115E3C] hover:underline inline-flex items-center"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </a>
                      )}
                    </p>
                    <p className="text-xs text-[#54645D] font-mono break-all">{src.sourceDetail}</p>
                  </div>

                  <span className="font-mono text-sm font-semibold text-[#9A5004] tabular-nums shrink-0">
                    {src.similarityPercent.toFixed(1)}% match
                  </span>
                </div>

                {src.matchedExcerpt && (
                  <div className="rounded-lg bg-[#F5F9F7] border border-[#E5EDE9] px-3 py-2 text-xs font-mono text-[#2A3832] flex items-start gap-2">
                    <FileCode2 className="w-3.5 h-3.5 text-[#54645D] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="break-words">{src.matchedExcerpt}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
