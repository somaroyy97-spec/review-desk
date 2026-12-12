import { useEffect, useState } from 'react';
import { Download, ExternalLink, FileText, RefreshCw } from 'lucide-react';
import { Button } from './ui/primitives';
import { fetchSignedFileUrl, type AuthRequestContext } from '../lib/apiClient';
import { formatBytes } from '../lib/submissionRules';
import type { SubmissionVersion } from '../types/reviewDesk';

interface LazyPdfPreviewProps {
  version: SubmissionVersion;
  authCtx: AuthRequestContext;
  onDownload: () => void;
}

export default function LazyPdfPreview({ version, authCtx, onDownload }: LazyPdfPreviewProps) {
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'embed' | 'extracted'>('embed');

  const loadSignedUrl = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSignedFileUrl(authCtx, version.id, 'preview');
      setSignedUrl(res.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load authorized PDF preview.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSignedUrl();
  }, [version.id]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[420px] rounded-xl border border-[#E2EAE6] bg-[#F8FBF9] p-6 text-sm text-[#54645D]">
        <div className="h-8 w-8 rounded-full border-2 border-[#B8E3CD] border-t-[#18794E] animate-spin" />
        <p className="mt-3">Preparing authorized PDF preview…</p>
      </div>
    );
  }

  if (error || !signedUrl) {
    return (
      <div role="alert" className="rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] p-6 space-y-3">
        <p className="text-sm font-medium text-[#9B1C1C]">{error || 'PDF preview unavailable.'}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => void loadSignedUrl()}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry preview
          </Button>
          <Button variant="primary" size="sm" onClick={onDownload}>
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download PDF
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#4D5D56]">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-4 h-4 text-[#115E3C] shrink-0" aria-hidden="true" />
          <span className="font-medium text-[#0B1210] break-all">{version.originalFilename}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{formatBytes(version.fileSizeBytes)}</span>
        </div>

        <div className="flex items-center gap-2">
          {version.previewTextExcerpt && (
            <div className="inline-flex rounded-lg border border-[#DCE6E1] bg-[#F3F8F5] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('embed')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  viewMode === 'embed' ? 'bg-white text-[#0B1210] shadow-xs' : 'text-[#54645D]'
                }`}
              >
                PDF viewer
              </button>
              <button
                type="button"
                onClick={() => setViewMode('extracted')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  viewMode === 'extracted' ? 'bg-white text-[#0B1210] shadow-xs' : 'text-[#54645D]'
                }`}
              >
                Readable text
              </button>
            </div>
          )}
          <a
            href={signedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#D4DFD9] bg-white px-3 py-1.5 text-xs font-medium text-[#0B1210] hover:bg-[#F5FBF8]"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Open PDF</span>
          </a>
        </div>
      </div>

      {viewMode === 'embed' ? (
        <div className="rounded-xl border border-[#DCE6E1] bg-[#F6FAF8] overflow-hidden">
          <object
            data={`${signedUrl}#toolbar=1&navpanes=0`}
            type="application/pdf"
            aria-label={`PDF preview of ${version.originalFilename}`}
            className="w-full h-[520px] sm:h-[620px] block bg-white"
          >
            {/* Clean fallback when browser disables inline PDF rendering */}
            <div className="p-6 space-y-4">
              <p className="text-sm font-medium text-[#0B1210]">
                Inline PDF rendering is unavailable in this browser.
              </p>
              {version.previewTextExcerpt && (
                <pre className="rounded-xl border border-[#DCE6E1] bg-white p-4 text-xs leading-relaxed text-[#1F2C27] whitespace-pre-wrap font-mono overflow-x-auto">
                  {version.previewTextExcerpt}
                </pre>
              )}
              <Button variant="secondary" size="sm" onClick={onDownload}>
                <Download className="w-4 h-4" aria-hidden="true" />
                Download {version.originalFilename}
              </Button>
            </div>
          </object>
        </div>
      ) : (
        <div className="rounded-xl border border-[#DCE6E1] bg-white p-5 sm:p-6 min-h-[420px]">
          <p className="text-xs font-medium text-[#54645D] pb-3 border-b border-[#EDF3F0]">
            Extracted document text — {version.originalFilename}
          </p>
          <pre className="mt-4 text-[13px] leading-relaxed text-[#1B2722] whitespace-pre-wrap font-mono overflow-x-auto">
            {version.previewTextExcerpt || 'No text layer extracted from this PDF.'}
          </pre>
        </div>
      )}
    </div>
  );
}
