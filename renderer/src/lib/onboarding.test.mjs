import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ONBOARDING_STEPS,
  ONBOARDING_STORAGE_KEY,
  ONBOARDING_VERSION,
  computeTourCardPosition,
  loadOnboardingState,
  markOnboardingCompleted,
  resetOnboardingState,
  shouldShowOnboarding,
} from './onboarding.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('onboarding steps and storage', () => {
  it('defines 5 valid unique onboarding steps', () => {
    assert.equal(ONBOARDING_STEPS.length, 5);
    const ids = new Set();
    for (const step of ONBOARDING_STEPS) {
      assert.ok(step.id && !ids.has(step.id));
      ids.add(step.id);
      assert.ok(step.title && step.title.trim().length > 0);
      assert.ok(step.description && step.description.trim().length > 0);
      assert.ok(step.badge && step.badge.trim().length > 0);
    }
  });

  it('shows onboarding when storage is empty or corrupted', () => {
    const storage = createMemoryStorage();
    assert.equal(shouldShowOnboarding(storage), true);

    storage.setItem(ONBOARDING_STORAGE_KEY, '{not-json');
    assert.deepEqual(loadOnboardingState(storage), {
      completed: false,
      version: 0,
      dismissedAt: null,
    });
    assert.equal(shouldShowOnboarding(storage), true);
  });

  it('persists completion and supports reset', () => {
    const storage = createMemoryStorage();
    const record = markOnboardingCompleted(storage);
    assert.equal(record.completed, true);
    assert.equal(record.version, ONBOARDING_VERSION);
    assert.equal(shouldShowOnboarding(storage), false);

    resetOnboardingState(storage);
    assert.equal(shouldShowOnboarding(storage), true);
  });

  it('handles older stored versions by showing onboarding again', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({ completed: true, version: ONBOARDING_VERSION - 1 })
    );
    assert.equal(shouldShowOnboarding(storage), true);
  });

  it('handles missing window gracefully without throwing', () => {
    const prev = globalThis.window;
    delete globalThis.window;
    try {
      assert.equal(shouldShowOnboarding(), true);
      assert.equal(markOnboardingCompleted().completed, true);
      assert.equal(resetOnboardingState(), false);
    } finally {
      if (prev !== undefined) globalThis.window = prev;
    }
  });
});

describe('computeTourCardPosition', () => {
  it('centers card when targetRect is absent or placement is center', () => {
    const pos = computeTourCardPosition({
      targetRect: null,
      viewportWidth: 1200,
      viewportHeight: 800,
      cardWidth: 400,
      cardHeight: 200,
      placement: 'center',
    });
    assert.equal(pos.centered, true);
    assert.equal(pos.left, 400);
    assert.equal(pos.top, 300);
  });

  it('places card to the right of sidebar target', () => {
    const pos = computeTourCardPosition({
      targetRect: { top: 60, left: 10, width: 260, height: 600 },
      viewportWidth: 1280,
      viewportHeight: 720,
      cardWidth: 360,
      cardHeight: 240,
      placement: 'right',
    });
    assert.equal(pos.placement, 'right');
    assert.equal(pos.left, 284);
    assert.equal(pos.top, 80);
  });

  it('aligns bottom-end card to right edge of target and clamps within viewport', () => {
    const pos = computeTourCardPosition({
      targetRect: { top: 10, left: 950, width: 150, height: 32 },
      viewportWidth: 1200,
      viewportHeight: 760,
      cardWidth: 376,
      cardHeight: 240,
      placement: 'bottom-end',
    });
    assert.equal(pos.placement, 'bottom-end');
    assert.equal(pos.left, 724);
    assert.equal(pos.top, 56);
  });

  it('flips above target when bottom placement overflows viewport', () => {
    const pos = computeTourCardPosition({
      targetRect: { top: 560, left: 300, width: 400, height: 48 },
      viewportWidth: 1200,
      viewportHeight: 640,
      cardWidth: 360,
      cardHeight: 240,
      placement: 'bottom',
    });
    assert.equal(pos.placement, 'top');
    assert.equal(pos.top, 306);
  });

  it('clamps cleanly inside tight 1000x640 viewports', () => {
    const pos = computeTourCardPosition({
      targetRect: { top: 12, left: 4, width: 80, height: 28 },
      viewportWidth: 1000,
      viewportHeight: 640,
      cardWidth: 376,
      cardHeight: 260,
      placement: 'bottom-end',
    });
    assert.ok(pos.left >= 16 && pos.left + 376 <= 1000 - 16);
    assert.ok(pos.top >= 16 && pos.top + 260 <= 640 - 16);
  });
});
