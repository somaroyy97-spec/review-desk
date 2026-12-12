export const SPLASH_SESSION_KEY = 'reviewdesk_launch_splash_v2';

/**
 * Total visual duration (hold + exit fade) is strictly bounded to <= 2000ms.
 * Hold = 1720ms, exit fade = 220ms -> 1940ms total.
 */
export const SPLASH_HOLD_MS = 1720;
export const SPLASH_EXIT_MS = 220;
export const SPLASH_REDUCED_HOLD_MS = 450;
export const MAX_SPLASH_TOTAL_MS = 2000;

export interface SplashDecisionInput {
  pathname: string;
  search: string;
  hash: string;
  prefersReducedMotion: boolean;
}

export interface SplashPlan {
  shouldShow: boolean;
  holdMs: number;
  exitMs: number;
  reducedMotion: boolean;
}

/**
 * Shows the branded <= 2s loading screen on every fresh app launch / root reload,
 * while letting automated checks (?autostart=1) and direct deep links bypass it immediately.
 */
export function evaluateSplashPlan(input: SplashDecisionInput): SplashPlan {
  const params = new URLSearchParams(input.search);
  const hasAutostart = params.get('autostart') === '1';
  const hasDeepLinkHash = input.hash.length > 1;
  const isNonRootPath = input.pathname !== '/' && input.pathname !== '';

  if (hasAutostart || hasDeepLinkHash || isNonRootPath) {
    return {
      shouldShow: false,
      holdMs: 0,
      exitMs: 0,
      reducedMotion: input.prefersReducedMotion,
    };
  }

  const holdMs = input.prefersReducedMotion ? SPLASH_REDUCED_HOLD_MS : SPLASH_HOLD_MS;
  const exitMs = input.prefersReducedMotion ? 120 : SPLASH_EXIT_MS;

  return {
    shouldShow: true,
    holdMs,
    exitMs,
    reducedMotion: input.prefersReducedMotion,
  };
}
