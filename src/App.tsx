import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { getInitialSplashPlan, LaunchSplash } from './components/LaunchSplash';
import type { SplashPlan } from './lib/splashRules';
import { FloatingNavbar, type ActiveRoute } from './components/FloatingNavbar';
import { LandingPage } from './components/LandingPage';
import { StudentPortal } from './components/StudentPortal';
import { ReviewerPortal } from './components/ReviewerPortal';
import { HowToUseDialog, InstallGuideDialog, SignInDialog } from './components/AppDialogs';
import { Button } from './components/ui/primitives';
import {
  fetchAppConfig,
  fetchMe,
  fetchReviewerAssignments,
  fetchReviewQueue,
  fetchStudentAssignments,
  logoutApi,
  type AppMode,
  type AuthRequestContext,
} from './lib/apiClient';
import { supabaseClient } from './lib/supabaseClient';
import { useOnlineStatus, usePWAInstall } from './lib/usePWA';
import type {
  Assignment,
  Course,
  ReviewQueueItem,
  StudentAssignmentItem,
  UserProfile,
} from './types/reviewDesk';

const DEMO_STORAGE_KEY = 'reviewdesk_demo_user_v1';

export default function App() {
  const [splashPlan, setSplashPlan] = useState<SplashPlan>(() => getInitialSplashPlan());
  const [route, setRoute] = useState<ActiveRoute>('landing');

  const [supabaseConfigured, setSupabaseConfigured] = useState(false);
  const [wsEnabled, setWsEnabled] = useState(true);
  const [mode, setMode] = useState<AppMode>('demo');
  const [actor, setActor] = useState<UserProfile | null>(null);
  const [accessToken, setAccessToken] = useState<string | undefined>(undefined);
  const [demoUsers, setDemoUsers] = useState<UserProfile[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [landingPreview, setLandingPreview] = useState<StudentAssignmentItem | null>(null);

  // Student & Reviewer data states
  const [studentItems, setStudentItems] = useState<StudentAssignmentItem[]>([]);
  const [reviewerAssignments, setReviewerAssignments] = useState<Assignment[]>([]);
  const [reviewQueue, setReviewQueue] = useState<ReviewQueueItem[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  const [selectedSubmissionId, setSelectedSubmissionId] = useState<string | null>(null);

  // Modals & PWA / offline safety
  const [signInOpen, setSignInOpen] = useState(false);
  const [howToUseOpen, setHowToUseOpen] = useState(false);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [isWorkspaceBusy, setIsWorkspaceBusy] = useState(false);

  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install, updateReady, applyUpdate } = usePWAInstall();

  const authCtx: AuthRequestContext = useMemo(
    () => ({
      mode,
      demoUserId: mode === 'demo' ? actor?.id : undefined,
      accessToken: mode === 'supabase' ? accessToken : undefined,
    }),
    [mode, actor?.id, accessToken]
  );

  const refreshRoleData = useCallback(
    async (targetActor: UserProfile, targetCtx: AuthRequestContext) => {
      setDataLoading(true);
      setDataError(null);
      try {
        if (targetActor.role === 'student') {
          const items = await fetchStudentAssignments(targetCtx);
          setStudentItems(items);
        } else {
          const [asgns, queue] = await Promise.all([
            fetchReviewerAssignments(targetCtx),
            fetchReviewQueue(targetCtx),
          ]);
          setReviewerAssignments(asgns);
          setReviewQueue(queue);
        }
      } catch (err) {
        setDataError(err instanceof Error ? err.message : 'Unable to load workspace data.');
      } finally {
        setDataLoading(false);
      }
    },
    []
  );

  // Initial config + restore active Supabase session (or persisted Demo session on reload)
  useEffect(() => {
    let active = true;
    const boot = async () => {
      try {
        const cfg = await fetchAppConfig();
        if (!active) return;
        setSupabaseConfigured(cfg.supabaseConfigured);
        setWsEnabled(cfg.wsEnabled ?? true);
        setDemoUsers(cfg.demoUsers);
        setCourses(cfg.demoCourses);
        setLandingPreview(cfg.landingPreview);

        // Check real HttpOnly-cookie Supabase session first if configured (no tokens in localStorage)
        if (cfg.supabaseConfigured) {
          const ctx: AuthRequestContext = { mode: 'supabase' };
          try {
            const me = await fetchMe(ctx);
            if (!active) return;
            if (me.realtimeToken && supabaseClient) {
              supabaseClient.realtime.setAuth(me.realtimeToken);
            }
            setMode('supabase');
            setAccessToken(undefined);
            setActor(me.user);
            setCourses(me.courses);
            const hash = window.location.hash.replace(/^#/, '');
            if (hash.startsWith('assignment=') && me.user.role === 'student') {
              setSelectedAssignmentId(hash.slice('assignment='.length));
              setRoute('student_assignments');
            } else if (hash.startsWith('submission=') && me.user.role === 'reviewer') {
              setSelectedSubmissionId(hash.slice('submission='.length));
              setRoute('reviewer_queue');
            } else {
              setRoute(me.user.role === 'reviewer' ? 'reviewer_queue' : 'student_assignments');
            }
            void refreshRoleData(me.user, ctx);
            return;
          } catch (meErr) {
            const status = (meErr as { status?: number })?.status;
            // 401 simply means visitor has not signed in yet
            if (status !== 401 && active && navigator.onLine) {
              setDataError(meErr instanceof Error ? meErr.message : 'Unable to connect to Supabase session.');
            }
          }
        }

        // Restore demo sandbox session across page refreshes if user was already in demo
        const savedDemoUserId = window.sessionStorage.getItem(DEMO_STORAGE_KEY);
        if (savedDemoUserId && cfg.demoUsers.some((u) => u.id === savedDemoUserId)) {
          const ctx: AuthRequestContext = { mode: 'demo', demoUserId: savedDemoUserId };
          const me = await fetchMe(ctx);
          if (!active) return;
          setMode('demo');
          setActor(me.user);
          setCourses(me.courses);
          const hash = window.location.hash.replace(/^#/, '');
          if (hash.startsWith('assignment=')) {
            setSelectedAssignmentId(hash.slice('assignment='.length));
            setRoute('student_assignments');
          } else if (hash.startsWith('submission=')) {
            setSelectedSubmissionId(hash.slice('submission='.length));
            setRoute('reviewer_queue');
          } else {
            setRoute(me.user.role === 'reviewer' ? 'reviewer_queue' : 'student_assignments');
          }
          void refreshRoleData(me.user, ctx);
        }
      } catch (bootErr) {
        if (active && navigator.onLine) {
          setDataError(bootErr instanceof Error ? bootErr.message : 'Unable to connect to Review Desk backend.');
        }
      }
    };
    void boot();
    return () => {
      active = false;
    };
  }, [refreshRoleData]);

  // Keep Supabase token refreshed and handle auth callback URL exchanges (/auth/callback, ?code=, #access_token=)
  useEffect(() => {
    if (!supabaseClient) return;
    const { data: sub } = supabaseClient.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        setActor((prev) => (mode === 'supabase' ? null : prev));
        setAccessToken(undefined);
        return;
      }
      const nextToken = session?.access_token;
      if (!nextToken) return;
      if (event === 'TOKEN_REFRESHED') {
        setAccessToken(nextToken);
      } else if (event === 'SIGNED_IN' && window.location.pathname.startsWith('/auth/callback')) {
        window.history.replaceState(null, '', '/');
        const ctx: AuthRequestContext = { mode: 'supabase', accessToken: nextToken };
        fetchMe(ctx)
          .then((me) => {
            setMode('supabase');
            setAccessToken(nextToken);
            setActor(me.user);
            setCourses(me.courses);
            setRoute(me.user.role === 'reviewer' ? 'reviewer_queue' : 'student_assignments');
            void refreshRoleData(me.user, ctx);
          })
          .catch((err) => {
            setDataError(err instanceof Error ? err.message : 'Unable to complete sign-in.');
          });
      }
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, [mode, refreshRoleData]);

  // Enter isolated demo sandbox (defaults to Aarav Sharma student so first-run workflow matches brief)
  const enterDemoAs = async (userId: string) => {
    const ctx: AuthRequestContext = { mode: 'demo', demoUserId: userId };
    try {
      const me = await fetchMe(ctx);
      window.sessionStorage.setItem(DEMO_STORAGE_KEY, me.user.id);
      setMode('demo');
      setAccessToken(undefined);
      setActor(me.user);
      setCourses(me.courses);
      setSelectedAssignmentId(null);
      setSelectedSubmissionId(null);
      window.history.replaceState(null, '', '/');
      const nextRoute: ActiveRoute =
        me.user.role === 'reviewer' ? 'reviewer_queue' : 'student_assignments';
      setRoute(nextRoute);
      await refreshRoleData(me.user, ctx);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Unable to enter demo.');
    }
  };

  const handleExploreDemo = () => {
    const defaultStudent = demoUsers.find((u) => u.role === 'student')?.id ?? 'demo-student-aarav';
    void enterDemoAs(defaultStudent);
  };

  const handleSupabaseSignedIn = async (session: {
    user: UserProfile;
    courses: Course[];
    realtimeToken?: string;
  }): Promise<void> => {
    window.sessionStorage.removeItem(DEMO_STORAGE_KEY);
    if (session.realtimeToken && supabaseClient) {
      supabaseClient.realtime.setAuth(session.realtimeToken);
    }
    const ctx: AuthRequestContext = { mode: 'supabase' };
    setDataError(null);
    setMode('supabase');
    setAccessToken(undefined);
    setActor(session.user);
    setCourses(session.courses);
    setSelectedAssignmentId(null);
    setSelectedSubmissionId(null);
    setRoute(session.user.role === 'reviewer' ? 'reviewer_queue' : 'student_assignments');
    await refreshRoleData(session.user, ctx);
  };

  const handleSignOut = async () => {
    if (mode === 'supabase') {
      await logoutApi();
      if (supabaseClient) {
        await supabaseClient.auth.signOut().catch(() => {});
      }
    }
    window.sessionStorage.removeItem(DEMO_STORAGE_KEY);
    if ('caches' in window) {
      caches
        .keys()
        .then((keys) =>
          Promise.all(keys.filter((k) => !k.startsWith('workbox-precache')).map((k) => caches.delete(k)))
        )
        .catch(() => {});
    }
    window.history.replaceState(null, '', '/');
    setActor(null);
    setAccessToken(undefined);
    setStudentItems([]);
    setReviewerAssignments([]);
    setReviewQueue([]);
    setSelectedAssignmentId(null);
    setSelectedSubmissionId(null);
    setRoute('landing');
    fetchAppConfig()
      .then((cfg) => setLandingPreview(cfg.landingPreview))
      .catch(() => {});
  };

  const handleNavigate = (target: ActiveRoute) => {
    setSelectedAssignmentId(null);
    setSelectedSubmissionId(null);
    setRoute(target);
    if (target === 'landing') {
      window.history.replaceState(null, '', '/');
    } else if (actor) {
      void refreshRoleData(actor, authCtx);
    }
  };

  const handleSelectAssignment = (assignmentId: string | null) => {
    setSelectedAssignmentId(assignmentId);
    if (assignmentId) {
      window.history.replaceState(null, '', `/#assignment=${encodeURIComponent(assignmentId)}`);
    } else {
      window.history.replaceState(null, '', '/');
    }
  };

  const handleSelectSubmission = (submissionId: string | null) => {
    setSelectedSubmissionId(submissionId);
    if (submissionId) {
      window.history.replaceState(null, '', `/#submission=${encodeURIComponent(submissionId)}`);
    } else {
      window.history.replaceState(null, '', '/');
    }
  };

  const handleInstallAction = async () => {
    if (isInstallable) {
      await install();
    } else {
      setInstallGuideOpen(true);
    }
  };

  const handleSplashDone = useCallback(() => {
    setSplashPlan((prev) => ({
      ...prev,
      shouldShow: false,
    }));
  }, []);

  const isLanding = route === 'landing' || !actor;

  return (
    <div className={isLanding ? 'rd-landing-canvas min-h-screen flex flex-col' : 'rd-app-canvas min-h-screen flex flex-col'}>
      {splashPlan.shouldShow && (
        <LaunchSplash
          plan={splashPlan}
          onDone={handleSplashDone}
        />
      )}

      <FloatingNavbar
        route={isLanding ? 'landing' : route}
        actor={actor}
        mode={mode}
        supabaseConfigured={supabaseConfigured}
        demoUsers={demoUsers}
        canInstallPWA={isInstallable}
        isPWAInstalled={isInstalled}
        isIOS={isIOS}
        onNavigate={handleNavigate}
        onExploreDemo={handleExploreDemo}
        onOpenSignIn={() => setSignInOpen(true)}
        onSignOut={() => void handleSignOut()}
        onSwitchDemoUser={(uid) => void enterDemoAs(uid)}
        onOpenHowToUse={() => setHowToUseOpen(true)}
        onInstallPWA={() => void handleInstallAction()}
      />

      {/* Offline Connectivity Notice */}
      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="mx-auto mt-3 w-[calc(100%-24px)] max-w-5xl rounded-xl border border-[#F2D28B] bg-[#FEF9EC] px-4 py-2.5 text-xs sm:text-sm text-[#7D4B16] flex items-center gap-2.5"
        >
          <WifiOff className="w-4 h-4 shrink-0 text-[#9A5004]" aria-hidden="true" />
          <span>
            You are offline. Uploading coursework and publishing reviews require reconnecting—your open selection and drafts are preserved.
          </span>
        </div>
      )}

      {/* Connection / Session Error Banner on Landing */}
      {isLanding && dataError && (
        <div
          role="alert"
          className="mx-auto mt-3 w-[calc(100%-24px)] max-w-5xl rounded-xl border border-[#F2C6C6] bg-[#FFF5F5] px-4 py-2.5 text-xs sm:text-sm text-[#9B1C1C]"
        >
          {dataError}
        </div>
      )}

      {/* Non-Disruptive App Update Banner (never interrupts an active upload or open feedback draft) */}
      {updateReady && !isWorkspaceBusy && (
        <div
          role="status"
          aria-live="polite"
          className="mx-auto mt-3 w-[calc(100%-24px)] max-w-5xl rounded-xl border border-[#B8E3CD] bg-[#EBF8F1] px-4 py-2.5 text-xs sm:text-sm text-[#115E3C] flex flex-wrap items-center justify-between gap-3"
        >
          <span>A newer version of Review Desk is ready.</span>
          <Button variant="mint" size="sm" onClick={() => void applyUpdate()}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Update now</span>
          </Button>
        </div>
      )}

      {isLanding ? (
        <LandingPage
          previewItem={landingPreview}
          actor={actor}
          supabaseConfigured={supabaseConfigured}
          isOnline={isOnline}
          onExploreDemo={handleExploreDemo}
          onOpenSignIn={() => setSignInOpen(true)}
          onContinueWorkspace={() => {
            if (!actor) return;
            const target = actor.role === 'reviewer' ? 'reviewer_queue' : 'student_assignments';
            setRoute(target);
            void refreshRoleData(actor, authCtx);
          }}
        />
      ) : (
        <div className="flex-1 flex flex-col">
          {/* Demo Mode Scope Banner (clearly distinguishes isolated sandbox from real accounts) */}
          {mode === 'demo' && (
            <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#CBE9D9] bg-[#EFFAF4] px-4 py-2 text-xs text-[#115E3C]">
                <span>
                  <strong>Demo sandbox</strong> · Signed in as <strong>{actor.fullName}</strong> (
                  {actor.role === 'reviewer' ? 'Reviewer' : 'Student'}) · Isolated from real Supabase accounts.
                </span>
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5 w-full sm:w-auto">
                  {demoUsers.map((u) => {
                    const tokens = u.fullName.split(' ');
                    const shortName = /^(Prof\.|Dr\.)$/i.test(tokens[0]) && tokens[1] ? tokens[1] : tokens[0];
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => void enterDemoAs(u.id)}
                        className={`min-h-[34px] rounded-full px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap text-center ${
                          u.id === actor.id
                            ? 'bg-[#D5EFE2] text-[#0B1210] border border-[#8BCBA9] font-semibold'
                            : 'bg-white text-[#115E3C] border border-[#C6E6D5] hover:bg-[#E4F5EC]'
                        }`}
                      >
                        {shortName} ({u.role === 'reviewer' ? 'Rev' : 'Stu'})
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-6 sm:py-8">
            {actor.role === 'student' ? (
              <StudentPortal
                view={route === 'student_submissions' ? 'student_submissions' : 'student_assignments'}
                items={studentItems}
                loading={dataLoading}
                error={dataError}
                authCtx={authCtx}
                isOnline={isOnline}
                selectedAssignmentId={selectedAssignmentId}
                onSelectAssignment={handleSelectAssignment}
                onRefresh={() => void refreshRoleData(actor, authCtx)}
                onBusyChange={setIsWorkspaceBusy}
              />
            ) : (
              <ReviewerPortal
                view={route === 'reviewer_assignments' ? 'reviewer_assignments' : 'reviewer_queue'}
                actor={actor}
                mode={mode}
                wsEnabled={wsEnabled}
                courses={courses}
                assignments={reviewerAssignments}
                queueItems={reviewQueue}
                loading={dataLoading}
                error={dataError}
                authCtx={authCtx}
                isOnline={isOnline}
                selectedSubmissionId={selectedSubmissionId}
                onSelectSubmission={handleSelectSubmission}
                onRefreshAll={() => void refreshRoleData(actor, authCtx)}
                onBusyChange={setIsWorkspaceBusy}
              />
            )}
          </main>

          <footer className="border-t border-[#E6EEEA] bg-white pb-24 md:pb-0">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#54645D]">
              <span>Review Desk · CS-304 Lab Portal</span>
              <span className="font-medium text-[#0B1210]">Made with love By soma roy</span>
            </div>
          </footer>
        </div>
      )}

      <SignInDialog
        open={signInOpen}
        onOpenChange={setSignInOpen}
        supabaseConfigured={supabaseConfigured}
        onSupabaseSignedIn={handleSupabaseSignedIn}
        onExploreDemo={handleExploreDemo}
      />

      <HowToUseDialog open={howToUseOpen} onOpenChange={setHowToUseOpen} />

      <InstallGuideDialog
        open={installGuideOpen}
        onOpenChange={setInstallGuideOpen}
        isIOS={isIOS}
      />
    </div>
  );
}
