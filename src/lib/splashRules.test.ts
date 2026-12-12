import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSplashPlan,
  MAX_SPLASH_TOTAL_MS,
  SPLASH_HOLD_MS,
  SPLASH_EXIT_MS,
} from './splashRules';

test('default launch shows branded loading screen strictly within 2 seconds', () => {
  const plan = evaluateSplashPlan({
    pathname: '/',
    search: '',
    hash: '',
    prefersReducedMotion: false,
  });
  assert.equal(plan.shouldShow, true);
  assert.equal(plan.holdMs, SPLASH_HOLD_MS);
  assert.equal(plan.exitMs, SPLASH_EXIT_MS);
  assert.ok(plan.holdMs + plan.exitMs <= MAX_SPLASH_TOTAL_MS);
});

test('reduced motion uses brief static fade well within 2 seconds', () => {
  const plan = evaluateSplashPlan({
    pathname: '/',
    search: '',
    hash: '',
    prefersReducedMotion: true,
  });
  assert.equal(plan.shouldShow, true);
  assert.equal(plan.reducedMotion, true);
  assert.ok(plan.holdMs + plan.exitMs <= 600);
});

test('bypasses loading screen for ?autostart=1 and direct deep links', () => {
  assert.equal(
    evaluateSplashPlan({
      pathname: '/',
      search: '?autostart=1',
      hash: '',
      prefersReducedMotion: false,
    }).shouldShow,
    false
  );
  assert.equal(
    evaluateSplashPlan({
      pathname: '/',
      search: '',
      hash: '#assignment=asgn-1',
      prefersReducedMotion: false,
    }).shouldShow,
    false
  );
});
