import { useState } from 'react';
import {
  BookOpen,
  ClipboardList,
  Download,
  FileCheck2,
  Home,
  Inbox,
  LogIn,
  LogOut,
  Menu,
  Sparkles,
  Users,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { PWAInstallButton } from './PWAInstallButton';
import { Button, Dialog, DialogTrigger, SheetContent, cn } from './ui/primitives';
import type { UserProfile } from '../types/reviewDesk';
import type { AppMode } from '../lib/apiClient';

export type ActiveRoute =
  | 'landing'
  | 'student_assignments'
  | 'student_submissions'
  | 'reviewer_assignments'
  | 'reviewer_queue';

interface FloatingNavbarProps {
  route: ActiveRoute;
  actor: UserProfile | null;
  mode: AppMode;
  supabaseConfigured: boolean;
  demoUsers: UserProfile[];
  canInstallPWA: boolean;
  isPWAInstalled: boolean;
  isIOS: boolean;
  onNavigate: (route: ActiveRoute) => void;
  onExploreDemo: () => void;
  onOpenSignIn: () => void;
  onSignOut: () => void;
  onSwitchDemoUser: (userId: string) => void;
  onOpenHowToUse: () => void;
  onInstallPWA: () => void;
}

export function FloatingNavbar({
  route,
  actor,
  mode,
  supabaseConfigured,
  demoUsers,
  canInstallPWA,
  isPWAInstalled,
  isIOS,
  onNavigate,
  onExploreDemo,
  onOpenSignIn,
  onSignOut,
  onSwitchDemoUser,
  onOpenHowToUse,
  onInstallPWA,
}: FloatingNavbarProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const navItems: Array<{ id: ActiveRoute; label: string }> = actor
    ? actor.role === 'reviewer'
      ? [
          { id: 'reviewer_queue', label: 'Review Queue' },
          { id: 'reviewer_assignments', label: 'Assignments' },
        ]
      : [
          { id: 'student_assignments', label: 'Assignments' },
          { id: 'student_submissions', label: 'My Submissions' },
        ]
    : [
        { id: 'landing', label: 'Overview' },
      ];

  const handleNavClick = (target: ActiveRoute) => {
    setMenuOpen(false);
    onNavigate(target);
  };

  return (
    <>
    <header className="sticky rd-safe-top rd-safe-x sm:px-6 z-40 pt-2.5 sm:pt-3 pointer-events-none">
      <div className="mx-auto max-w-5xl pointer-events-auto">
        <div className="rd-glass-capsule flex items-center justify-between gap-3 sm:gap-8 rounded-full pl-2.5 pr-2 sm:px-4 py-1.5 min-h-[56px] sm:min-h-[54px]">
          {/* Zone 1: Brand mark + single-line wordmark */}
          <button
            type="button"
            onClick={() => handleNavClick('landing')}
            className="flex items-center gap-2.5 min-h-[44px] pl-1 pr-2 rounded-full text-left cursor-pointer whitespace-nowrap shrink-0"
            aria-label="Review Desk home"
          >
            <BrandMark size={28} />
            <span className="text-[15px] font-semibold tracking-tight text-[#0B1210] whitespace-nowrap">
              Review Desk
            </span>
          </button>

          {/* Zone 2: Desktop role-aware navigation links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-[14px] font-medium"
          >
            {navItems.map((item) => {
              const active = route === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item.id)}
                  className={cn(
                    'relative py-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                    active
                      ? 'text-[#0B1210] font-semibold'
                      : 'text-[#475650] hover:text-[#0B1210]'
                  )}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-0.5 h-[2px] rounded-full bg-[#18794E]"
                    />
                  )}
                </button>
              );
            })}
            <button
              type="button"
              onClick={onOpenHowToUse}
              className="py-1.5 text-[#475650] hover:text-[#0B1210] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              How to Use
            </button>
          </nav>

          {/* Zone 3: Desktop PWA install + primary action + Menu drawer trigger (Mobile keeps wordmark + frosted glass hamburger inside capsule) */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden md:flex items-center gap-2">
              <PWAInstallButton
                canInstall={canInstallPWA}
                isInstalled={isPWAInstalled}
                isIOS={isIOS}
                onInstall={onInstallPWA}
                variant="compact"
              />
              {!actor ? (
                <Button variant="primary" size="sm" onClick={onExploreDemo}>
                  Explore demo
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setMenuOpen(true)}
                  aria-label={`Account menu for ${actor.fullName}`}
                  className="max-w-[190px]"
                >
                  <span className="truncate">{actor.fullName}</span>
                </Button>
              )}
            </div>

            <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
              <DialogTrigger asChild>
                <button
                  type="button"
                  aria-label="Open navigation menu"
                  aria-expanded={menuOpen}
                  className="rd-glass-trigger inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[#0B1210] transition-all active:scale-95 cursor-pointer"
                >
                  <Menu className="w-5 h-5" />
                </button>
              </DialogTrigger>

              <SheetContent
                title="Review Desk Menu"
                description="Role-aware navigation, workspace account controls, and app installation."
              >
                {/* Role-aware links */}
                <div className="flex flex-col gap-1">
                  <p className="px-2 pb-1 text-xs font-medium text-[#5A6B64]">Navigation</p>
                  <button
                    type="button"
                    onClick={() => handleNavClick('landing')}
                    className={cn(
                      'flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 text-sm font-medium transition-colors cursor-pointer text-left',
                      route === 'landing'
                        ? 'bg-[#E4F5EC] text-[#115E3C]'
                        : 'text-[#0B1210] hover:bg-[#F3F8F5]'
                    )}
                  >
                    <span>Landing overview</span>
                  </button>

                  {actor &&
                    navItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNavClick(item.id)}
                        className={cn(
                          'flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 text-sm font-medium transition-colors cursor-pointer text-left',
                          route === item.id
                            ? 'bg-[#E4F5EC] text-[#115E3C]'
                            : 'text-[#0B1210] hover:bg-[#F3F8F5]'
                        )}
                      >
                        <span>{item.label}</span>
                      </button>
                    ))}

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenHowToUse();
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-[#0B1210] hover:bg-[#F3F8F5] transition-colors cursor-pointer text-left"
                  >
                    <BookOpen className="w-4 h-4 text-[#4D5D56]" aria-hidden="true" />
                    <span>How to Use</span>
                  </button>
                </div>

                {/* PWA Install control */}
                {!isPWAInstalled && (
                  <div className="border-t border-[#E8EFEA] pt-4">
                    <p className="px-2 pb-2 text-xs font-medium text-[#5A6B64]">App installation</p>
                    <PWAInstallButton
                      canInstall={canInstallPWA}
                      isInstalled={isPWAInstalled}
                      isIOS={isIOS}
                      variant="drawer"
                      onInstall={() => {
                        setMenuOpen(false);
                        onInstallPWA();
                      }}
                    />
                  </div>
                )}

                {/* Account & Demo Sandbox Role Switcher (ONLY in Demo Mode!) */}
                <div className="border-t border-[#E8EFEA] pt-4 flex flex-col gap-3">
                  <p className="px-2 text-xs font-medium text-[#5A6B64]">Account</p>

                  {actor ? (
                    <div className="rounded-xl border border-[#E2EAE6] bg-[#F8FBF9] p-3.5">
                      <p className="text-sm font-semibold text-[#0B1210]">{actor.fullName}</p>
                      <p className="text-xs text-[#4D5D56] break-all mt-0.5">{actor.email}</p>
                      <p className="text-xs text-[#115E3C] font-medium mt-1.5">
                        {actor.role === 'reviewer' ? 'Assigned Reviewer' : 'Enrolled Student'} ·{' '}
                        {mode === 'demo' ? 'Demo sandbox' : 'Supabase account'}
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <Button
                        variant="primary"
                        size="md"
                        className="w-full"
                        onClick={() => {
                          setMenuOpen(false);
                          onExploreDemo();
                        }}
                      >
                        Explore demo
                      </Button>
                      <Button
                        variant="secondary"
                        size="md"
                        className="w-full"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenSignIn();
                        }}
                      >
                        <LogIn className="w-4 h-4" aria-hidden="true" />
                        <span>{supabaseConfigured ? 'Sign in with Supabase' : 'Sign in / Setup'}</span>
                      </Button>
                    </div>
                  )}

                  {/* Role switcher strictly isolated to the public Demo sandbox */}
                  {actor && mode === 'demo' && demoUsers.length > 0 && (
                    <div className="mt-1">
                      <div className="flex items-center gap-1.5 px-2 pb-2 text-xs font-medium text-[#5A6B64]">
                        <Users className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Switch demo account (sandbox only)</span>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {demoUsers.map((u) => {
                          const isCurrent = u.id === actor.id;
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() => {
                                setMenuOpen(false);
                                onSwitchDemoUser(u.id);
                              }}
                              className={cn(
                                'flex min-h-[44px] w-full flex-col justify-center rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer',
                                isCurrent
                                  ? 'border-[#B8E3CD] bg-[#E4F5EC] text-[#115E3C]'
                                  : 'border-[#E5EDE9] bg-white text-[#0B1210] hover:bg-[#F5FBF8]'
                              )}
                            >
                              <span className="text-[13px] font-medium leading-tight">
                                {u.fullName}
                              </span>
                              <span className="text-[11px] text-[#55655F] mt-0.5">
                                {u.role === 'reviewer' ? 'Reviewer' : 'Student'} · {u.email}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {actor && (
                    <Button
                      variant="secondary"
                      size="md"
                      className="w-full mt-1"
                      onClick={() => {
                        setMenuOpen(false);
                        onSignOut();
                      }}
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" />
                      <span>{mode === 'demo' ? 'Exit demo' : 'Sign out'}</span>
                    </Button>
                  )}
                </div>
              </SheetContent>
            </Dialog>
          </div>
        </div>
      </div>
    </header>

    {/* Mobile-only Floating Liquid-Glass Bottom Capsule Navigation Bar for one-handed thumb use */}
    <nav
      aria-label="Mobile capsule navigation"
      className="md:hidden fixed rd-safe-bottom rd-safe-x inset-x-0 z-40 pointer-events-none"
    >
      <div className="mx-auto max-w-[366px] pointer-events-auto">
        <div className="rd-glass-capsule flex items-center justify-around gap-1 rounded-full px-2 py-1.5 min-h-[60px]">
          {!actor ? (
            <>
              <button
                type="button"
                onClick={() => handleNavClick('landing')}
                aria-current={route === 'landing' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'landing'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <Home className="w-4 h-4" aria-hidden="true" />
                <span>Home</span>
              </button>
              <button
                type="button"
                onClick={onExploreDemo}
                className="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium text-[#0B1210] hover:bg-[#EAF6EF] transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4 text-[#115E3C]" aria-hidden="true" />
                <span>Demo</span>
              </button>
              {!isPWAInstalled && (
                <button
                  type="button"
                  onClick={onInstallPWA}
                  className="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium text-[#475650] hover:text-[#0B1210] transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>Install</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium text-[#475650] hover:text-[#0B1210] transition-colors cursor-pointer"
              >
                <Menu className="w-4 h-4" aria-hidden="true" />
                <span>Menu</span>
              </button>
            </>
          ) : actor.role === 'reviewer' ? (
            <>
              <button
                type="button"
                onClick={() => handleNavClick('reviewer_queue')}
                aria-current={route === 'reviewer_queue' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'reviewer_queue'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <Inbox className="w-4 h-4" aria-hidden="true" />
                <span>Queue</span>
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('reviewer_assignments')}
                aria-current={route === 'reviewer_assignments' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'reviewer_assignments'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <ClipboardList className="w-4 h-4" aria-hidden="true" />
                <span>Labs</span>
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('landing')}
                aria-current={route === 'landing' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'landing'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <Home className="w-4 h-4" aria-hidden="true" />
                <span>Home</span>
              </button>
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium text-[#475650] hover:text-[#0B1210] transition-colors cursor-pointer"
              >
                <Menu className="w-4 h-4" aria-hidden="true" />
                <span>Menu</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => handleNavClick('student_assignments')}
                aria-current={route === 'student_assignments' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'student_assignments'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <ClipboardList className="w-4 h-4" aria-hidden="true" />
                <span>Labs</span>
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('student_submissions')}
                aria-current={route === 'student_submissions' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'student_submissions'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <FileCheck2 className="w-4 h-4" aria-hidden="true" />
                <span>History</span>
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('landing')}
                aria-current={route === 'landing' ? 'page' : undefined}
                className={cn(
                  'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  route === 'landing'
                    ? 'bg-[#DDF3E7] text-[#115E3C] font-semibold'
                    : 'text-[#475650] hover:text-[#0B1210]'
                )}
              >
                <Home className="w-4 h-4" aria-hidden="true" />
                <span>Home</span>
              </button>
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-medium text-[#475650] hover:text-[#0B1210] transition-colors cursor-pointer"
              >
                <Menu className="w-4 h-4" aria-hidden="true" />
                <span>Menu</span>
              </button>
            </>
          )}
        </div>
      </div>
    </nav>
    </>
  );
}
