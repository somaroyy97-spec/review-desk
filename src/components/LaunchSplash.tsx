import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { BrandMark } from './BrandMark';
import {
  evaluateSplashPlan,
  SPLASH_SESSION_KEY,
  type SplashPlan,
} from '../lib/splashRules';

interface LaunchSplashProps {
  plan: SplashPlan;
  onDone: () => void;
}

export function getInitialSplashPlan(): SplashPlan {
  if (typeof window === 'undefined') {
    return { shouldShow: false, holdMs: 0, exitMs: 0, reducedMotion: false };
  }

  return evaluateSplashPlan({
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
    prefersReducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  });
}

export function LaunchSplash({ plan, onDone }: LaunchSplashProps) {
  const [visible, setVisible] = useState(true);
  const [progress, setProgress] = useState(plan.reducedMotion ? 100 : 12);
  const dismissedRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const dismiss = useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    try {
      window.sessionStorage.setItem(SPLASH_SESSION_KEY, '1');
    } catch {
      // ignore storage failure in private contexts
    }
    setProgress(100);
    setVisible(false);
    window.setTimeout(() => onDoneRef.current(), plan.exitMs);
  }, [plan.exitMs]);

  useEffect(() => {
    const startTime = performance.now();
    let rafId = 0;

    if (!plan.reducedMotion) {
      const tick = (now: number) => {
        if (dismissedRef.current) return;
        const elapsed = now - startTime;
        const ratio = Math.min(1, elapsed / Math.max(1, plan.holdMs - 140));
        // Smooth ease-out curve from 12% -> 100%
        const eased = 1 - Math.pow(1 - ratio, 3);
        setProgress(Math.round(12 + eased * 88));
        if (ratio < 1) {
          rafId = window.requestAnimationFrame(tick);
        }
      };
      rafId = window.requestAnimationFrame(tick);
    }

    const timer = window.setTimeout(dismiss, plan.holdMs);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        dismiss();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dismiss, plan.holdMs, plan.reducedMotion]);

  const statusText =
    progress < 55 ? 'Loading Review Desk…' : progress < 92 ? 'Preparing workspace…' : 'Ready';

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Review Desk loading screen"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: plan.exitMs / 1000, ease: 'easeOut' }}
          className="fixed inset-0 z-[100] flex flex-col items-center justify-between bg-white px-6 py-10"
          style={{
            backgroundImage:
              'radial-gradient(70% 52% at 50% 14%, #DDF5E8 0%, #EEF9F3 46%, #FFFFFF 100%)',
          }}
        >
          <div aria-hidden="true" className="h-6" />

          {/* Centered frosted liquid-glass loading card matching the Review Desk navbar & surfaces */}
          <motion.div
            initial={plan.reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: plan.reducedMotion ? 0.01 : 0.38, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-[340px] rounded-[28px] border border-[#D4E6DC] bg-white/88 backdrop-blur-xl px-7 py-8 text-center shadow-[0_20px_50px_rgba(11,18,16,0.08),0_2px_8px_rgba(17,94,60,0.05)]"
          >
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#EFFAF4] border border-[#D3EBD9] shadow-xs">
              <BrandMark size={44} />
            </div>

            <h1 className="mt-5 text-[21px] font-semibold tracking-tight text-[#0B1210]">
              Review Desk
            </h1>
            <p className="mt-1 text-xs font-medium text-[#54645D]">
              Lab submission &amp; feedback portal
            </p>

            {/* Determinate mint-to-emerald loading progress track */}
            <div className="mt-6">
              <div
                role="progressbar"
                aria-label="Loading Review Desk"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                className="mx-auto h-1.5 w-full overflow-hidden rounded-full bg-[#E5F2EB]"
              >
                <div
                  className="h-full rounded-full bg-[#18794E] transition-[width] duration-75 ease-out"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p
                aria-live="polite"
                className="mt-2.5 text-[11px] font-medium text-[#54645D] tabular-nums"
              >
                {statusText}
              </p>
            </div>

            <button
              type="button"
              onClick={dismiss}
              className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-full border border-[#D4DFD9] bg-white px-5 py-2 text-xs font-medium text-[#3D4C46] hover:bg-[#F3FAF6] hover:text-[#0B1210] transition-colors cursor-pointer"
            >
              Skip
            </button>
          </motion.div>

          <p className="text-xs font-medium text-[#54645D]">Made with love By soma roy</p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
