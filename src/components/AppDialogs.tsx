import { useState } from 'react';
import { AlertCircle, CheckCircle2, Share, Smartphone } from 'lucide-react';
import { Button, Dialog, DialogContent } from './ui/primitives';
import { loginWithPasswordApi, requestPasswordResetApi } from '../lib/apiClient';
import type { Course, UserProfile } from '../types/reviewDesk';

interface SignInDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  supabaseConfigured: boolean;
  onSupabaseSignedIn: (session: {
    user: UserProfile;
    courses: Course[];
    realtimeToken?: string;
  }) => Promise<void>;
  onExploreDemo: () => void;
}

export function SignInDialog({
  open,
  onOpenChange,
  supabaseConfigured,
  onSupabaseSignedIn,
  onExploreDemo,
}: SignInDialogProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      if (resetMode) {
        const res = await requestPasswordResetApi(email.trim());
        setNotice(res.message);
      } else {
        const session = await loginWithPasswordApi(email.trim(), password);
        setPassword('');
        await onSupabaseSignedIn(session);
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={supabaseConfigured ? 'Sign in to Review Desk' : 'Connect Supabase or explore demo'}
        description={
          supabaseConfigured
            ? 'Authenticate with your institutional Supabase account.'
            : 'Supabase environment variables are not configured in this preview.'
        }
      >
        {supabaseConfigured ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="signin-email" className="block text-xs font-medium text-[#2A3832]">
                Email address
              </label>
              <input
                id="signin-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@university.edu"
                className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3.5 text-sm text-[#0B1210] focus:border-[#18794E] focus:outline-none"
              />
            </div>
            {!resetMode && (
              <div>
                <label htmlFor="signin-password" className="block text-xs font-medium text-[#2A3832]">
                  Password
                </label>
                <input
                  id="signin-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1.5 w-full min-h-[44px] rounded-xl border border-[#CFDCD5] bg-white px-3.5 text-sm text-[#0B1210] focus:border-[#18794E] focus:outline-none"
                />
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setResetMode((prev) => !prev);
                  setError(null);
                  setNotice(null);
                }}
                className="text-xs font-medium text-[#115E3C] hover:underline cursor-pointer"
              >
                {resetMode ? 'Back to password sign-in' : 'Forgot password?'}
              </button>
            </div>

            {notice && (
              <div role="status" className="flex items-start gap-2 rounded-xl border border-[#B8E3CD] bg-[#EBF8F1] px-3.5 py-2.5 text-xs text-[#115E3C]">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{notice}</span>
              </div>
            )}

            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] px-3.5 py-2.5 text-xs text-[#9B1C1C]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <Button type="submit" variant="primary" size="md" className="w-full" disabled={submitting}>
                {submitting
                  ? resetMode
                    ? 'Sending reset link…'
                    : 'Signing in…'
                  : resetMode
                    ? 'Send password reset link'
                    : 'Sign in'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                className="w-full"
                onClick={() => {
                  onOpenChange(false);
                  onExploreDemo();
                }}
              >
                Explore isolated demo instead
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4 text-sm text-[#3E4D47]">
            <p>
              To enable real Supabase Auth, PostgreSQL RLS, private Storage, and Realtime channels, set{' '}
              <code className="text-xs bg-[#F2F7F4] px-1.5 py-0.5 rounded">VITE_SUPABASE_URL</code>,{' '}
              <code className="text-xs bg-[#F2F7F4] px-1.5 py-0.5 rounded">VITE_SUPABASE_ANON_KEY</code>, and{' '}
              <code className="text-xs bg-[#F2F7F4] px-1.5 py-0.5 rounded">SUPABASE_SERVICE_ROLE_KEY</code> (see{' '}
              <code className="text-xs bg-[#F2F7F4] px-1.5 py-0.5 rounded">.env.example</code> and <code className="text-xs bg-[#F2F7F4] px-1.5 py-0.5 rounded">README.md</code>).
            </p>
            <p>
              Right now you can complete the full student upload, automated similarity check, live collaborative review, and revision loop inside the isolated demo sandbox.
            </p>
            <div className="flex flex-col gap-2 pt-2">
              <Button
                type="button"
                variant="primary"
                size="md"
                className="w-full"
                onClick={() => {
                  onOpenChange(false);
                  onExploreDemo();
                }}
              >
                Explore demo
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function HowToUseDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="How to use Review Desk"
        description="Step-by-step workflow for students and assigned course reviewers."
      >
        <div className="space-y-4 text-sm text-[#3E4D47]">
          <div className="space-y-1.5">
            <h3 className="font-semibold text-[#0B1210]">1. Students: Submit &amp; revise</h3>
            <p className="leading-relaxed">
              Open <strong>My Assignments</strong>, choose an assignment, select a <code className="text-xs">.pdf</code> or <code className="text-xs">.zip</code> file, verify its size, and tap <strong>Submit version 1</strong>. You receive a confirmed receipt with IST timestamp and timeliness status. If a revision is requested, feedback appears directly above the upload area for Version 2.
            </p>
          </div>
          <div className="space-y-1.5">
            <h3 className="font-semibold text-[#0B1210]">2. Automated similarity checks</h3>
            <p className="leading-relaxed">
              Each upload starts a background comparison of extracted code and text against peer course submissions and public repository snippets. Reviewers inspect the percentage score in the Review Queue and matched excerpts inside the submission view.
            </p>
          </div>
          <div className="space-y-1.5">
            <h3 className="font-semibold text-[#0B1210]">3. Reviewers: Live co-drafting &amp; decisions</h3>
            <p className="leading-relaxed">
              Open any submission in the <strong>Review Queue</strong>. Active instructors viewing or drafting on the same version appear live in the presence bar, and private draft notes sync concurrently. Use <strong>Request revision</strong> (with actionable feedback) or <strong>Mark reviewed</strong>.
            </p>
          </div>
          <div className="rounded-xl border border-[#DCE6E1] bg-[#F8FBF9] p-3.5 text-xs text-[#43524C] flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#115E3C] shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              In Demo mode, switch between Aarav Sharma (Student), Diya Sen (Student), Prof. Ananya Mehta (Reviewer), and Dr. Kabir Rao (Co-Reviewer) from the top-right menu.
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function InstallGuideDialog({
  open,
  onOpenChange,
  isIOS,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isIOS: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Install Review Desk"
        description="Add Review Desk to your home screen or desktop dock for standalone launch."
      >
        <div className="space-y-4 text-sm text-[#3E4D47]">
          {isIOS ? (
            <ol className="space-y-2.5 list-decimal list-inside">
              <li>
                Tap the <Share className="inline w-4 h-4 mx-0.5 text-[#0B1210]" aria-hidden="true" /> <strong>Share</strong> button in Safari.
              </li>
              <li>
                Scroll down and select <strong>Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong>Add</strong> to launch Review Desk in standalone mode.
              </li>
            </ol>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-start gap-2.5">
                <Smartphone className="w-4 h-4 text-[#115E3C] shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  <strong>Chrome / Edge (Desktop &amp; Android):</strong> Click the install icon in your browser address bar or open the browser menu and select <strong>Install Review Desk</strong>.
                </p>
              </div>
              <p className="text-xs text-[#54645D]">
                Public assets and the offline shell are cached automatically; private submissions, files, and API calls always require an active connection.
              </p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
