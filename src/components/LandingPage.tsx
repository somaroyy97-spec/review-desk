import { motion } from 'motion/react';
import { ArrowRight, CheckCircle2, FileSearch, Users } from 'lucide-react';
import { Button } from './ui/primitives';
import { AssignmentDetailWorkspace } from './AssignmentDetailWorkspace';
import type { StudentAssignmentItem, UserProfile } from '../types/reviewDesk';

interface LandingPageProps {
  previewItem: StudentAssignmentItem | null;
  actor: UserProfile | null;
  supabaseConfigured: boolean;
  isOnline: boolean;
  onExploreDemo: () => void;
  onOpenSignIn: () => void;
  onContinueWorkspace: () => void;
}

export function LandingPage({
  previewItem,
  actor,
  supabaseConfigured,
  isOnline,
  onExploreDemo,
  onOpenSignIn,
  onContinueWorkspace,
}: LandingPageProps) {
  return (
    <div className="rd-landing-canvas min-h-[calc(100vh-70px)] flex flex-col">
      <main className="flex-1 mx-auto w-full max-w-5xl px-4 sm:px-6 pt-10 sm:pt-14 pb-16">
        {/* Hero Statement */}
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
          className="text-center max-w-3xl mx-auto"
        >
          <p className="text-xs sm:text-[13px] font-medium text-[#115E3C] tracking-tight">
            Coursework submission, similarity verification &amp; collaborative review
          </p>
          <h1
            className="mt-3 text-[2.15rem] sm:text-[3.1rem] lg:text-[3.5rem] font-semibold tracking-[-0.03em] leading-[1.08] text-[#0B1210]"
            style={{ textWrap: 'balance' }}
          >
            Your lab work, from submission to feedback.
          </h1>
          <p className="mt-4 text-[15px] sm:text-base leading-relaxed text-[#43524C] max-w-2xl mx-auto">
            Students submit versioned PDF and ZIP lab bundles with server-confirmed receipts. Reviewers inspect files, check automated similarity scores, and co-draft feedback in real time.
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            {actor ? (
              <Button variant="primary" size="lg" onClick={onContinueWorkspace}>
                <span>Open {actor.role === 'reviewer' ? 'Review Queue' : 'My Assignments'}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Button>
            ) : (
              <>
                <Button variant="primary" size="lg" onClick={onExploreDemo}>
                  <span>Explore demo</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </Button>
                <Button variant="secondary" size="lg" onClick={onOpenSignIn}>
                  {supabaseConfigured ? 'Sign in' : 'Sign in with Supabase'}
                </Button>
              </>
            )}
          </div>
        </motion.section>

        {/* Realistic Assignment Workspace directly beneath headline using the exact signed-in component */}
        <motion.section
          aria-label="Live workspace preview"
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
          className="mt-10 sm:mt-12"
        >
          {previewItem ? (
            <div className="shadow-[0_18px_50px_-24px_rgba(11,18,16,0.14)] rounded-2xl">
              <AssignmentDetailWorkspace
                assignment={previewItem.assignment}
                submission={previewItem.submission}
                isOnline={isOnline}
                previewMode
                onEnterDemoFromPreview={actor ? onContinueWorkspace : onExploreDemo}
              />
            </div>
          ) : (
            <div className="h-[420px] rounded-2xl border border-[#DCE6E1] bg-white animate-pulse" />
          )}
        </motion.section>

        {/* Concise Workflow Highlights */}
        <section
          aria-label="Core workflow"
          className="mt-14 pt-10 border-t border-[#E3EBE7] grid grid-cols-1 md:grid-cols-3 gap-8"
        >
          <div className="space-y-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#115E3C]">
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
            </div>
            <h2 className="text-[15px] font-semibold text-[#0B1210]">
              Immutable versions &amp; receipts
            </h2>
            <p className="text-sm leading-relaxed text-[#4D5D56]">
              File validation, deadline enforcement, and version numbering run on the server with idempotent upload keys and explicit IST timestamps.
            </p>
          </div>

          <div className="space-y-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#115E3C]">
              <FileSearch className="w-4 h-4" aria-hidden="true" />
            </div>
            <h2 className="text-[15px] font-semibold text-[#0B1210]">
              Automated similarity checks
            </h2>
            <p className="text-sm leading-relaxed text-[#4D5D56]">
              Every submitted PDF or ZIP triggers a background job comparing extracted code and text against peer submissions and public repositories.
            </p>
          </div>

          <div className="space-y-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#115E3C]">
              <Users className="w-4 h-4" aria-hidden="true" />
            </div>
            <h2 className="text-[15px] font-semibold text-[#0B1210]">
              Real-time collaborative reviews
            </h2>
            <p className="text-sm leading-relaxed text-[#4D5D56]">
              Instructors see live presence indicators on the same submission version, sync private draft notes concurrently, and stay protected against stale overwrites.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E6EEEA] bg-white pb-24 md:pb-0">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#54645D]">
          <span>Review Desk · CS-304 Lab Portal</span>
          <span className="font-medium text-[#0B1210]">Made with love By soma roy</span>
        </div>
      </footer>
    </div>
  );
}
