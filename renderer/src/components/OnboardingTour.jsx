import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'wild-ui/components/button';
import { ONBOARDING_STEPS, computeTourCardPosition } from '../lib/onboarding.js';

function findVisibleTarget(selectorList) {
  if (!selectorList || typeof document === 'undefined') return null;
  const parts = String(selectorList)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sel of parts) {
    try {
      const el = document.querySelector(sel);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { el, rect };
      }
    } catch {
      // Ignore invalid selector
    }
  }
  return null;
}

export function OnboardingTour({
  open = false,
  onComplete,
  onSkip,
  onOpenCodexAgent,
  onStepChange,
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
  }));
  const [cardSize, setCardSize] = useState({ width: 376, height: 256 });
  const cardRef = useRef(null);

  const step = ONBOARDING_STEPS[stepIndex] || ONBOARDING_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex >= ONBOARDING_STEPS.length - 1;

  useEffect(() => {
    if (open) {
      setStepIndex(0);
    }
  }, [open]);

  useEffect(() => {
    if (open && onStepChange) {
      onStepChange(step, stepIndex);
    }
  }, [open, onStepChange, step, stepIndex]);

  const measure = useCallback(() => {
    if (!open || typeof window === 'undefined') return;
    setViewport({ width: window.innerWidth, height: window.innerHeight });
    if (step?.targetSelector) {
      const found = findVisibleTarget(step.targetSelector);
      setTargetRect(
        found
          ? {
              top: found.rect.top,
              left: found.rect.left,
              width: found.rect.width,
              height: found.rect.height,
            }
          : null
      );
    } else {
      setTargetRect(null);
    }
  }, [open, step]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    measure();
    let rafId = 0;
    const schedule = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    const timer = window.setTimeout(measure, 160);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [open, measure]);

  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setCardSize((prev) =>
        Math.abs(prev.width - rect.width) > 2 || Math.abs(prev.height - rect.height) > 2
          ? { width: rect.width, height: rect.height }
          : prev
      );
    }
  }, [open, stepIndex]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (
          event.target?.closest?.('.palette-backdrop, .diff-quick-annotate-card')
        ) {
          return;
        }
        event.preventDefault();
        onSkip?.();
        return;
      }
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setStepIndex((i) => Math.min(ONBOARDING_STEPS.length - 1, i + 1));
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setStepIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onSkip]);

  const cardPos = useMemo(
    () =>
      computeTourCardPosition({
        targetRect,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        cardWidth: cardSize.width,
        cardHeight: cardSize.height,
        placement: step?.placement || 'bottom',
      }),
    [targetRect, viewport.width, viewport.height, cardSize.width, cardSize.height, step?.placement]
  );

  if (!open || !step) return null;

  const spotlightStyle = targetRect
    ? {
        top: `${Math.max(2, Math.round(targetRect.top - 4))}px`,
        left: `${Math.max(2, Math.round(targetRect.left - 4))}px`,
        width: `${Math.round(targetRect.width + 8)}px`,
        height: `${Math.round(targetRect.height + 8)}px`,
      }
    : null;

  return (
    <>
      {spotlightStyle ? (
        <div
          className="onboarding-spotlight"
          data-step-id={step.id}
          style={spotlightStyle}
          aria-hidden="true"
        />
      ) : null}

      <section
        ref={cardRef}
        className="onboarding-card"
        data-step-id={step.id}
        role="dialog"
        aria-modal="false"
        aria-label="GitReviewLite 新手引导"
        style={{
          top: `${cardPos.top}px`,
          left: `${cardPos.left}px`,
        }}
      >
        <header className="onboarding-head">
          <div className="onboarding-head-left">
            <span className="onboarding-badge">{step.badge}</span>
            <span className="onboarding-step-count">
              {stepIndex + 1} / {ONBOARDING_STEPS.length}
            </span>
          </div>
          <button
            type="button"
            className="onboarding-close-btn"
            aria-label="关闭新手引导"
            title="跳过并关闭引导 (Esc)"
            onClick={() => onSkip?.()}
          >
            ×
          </button>
        </header>

        <div className="onboarding-body">
          <h3 className="onboarding-title">{step.title}</h3>
          <p className="onboarding-desc">{step.description}</p>

          {Array.isArray(step.highlights) && step.highlights.length > 0 ? (
            <div className="onboarding-highlights">
              {step.highlights.map((item) => (
                <span key={item} className="onboarding-highlight-chip">
                  {item}
                </span>
              ))}
            </div>
          ) : null}

          {Array.isArray(step.keys) && step.keys.length > 0 ? (
            <div className="onboarding-keys">
              {step.keys.map((entry) => (
                <span key={entry.k} className="onboarding-key-pill">
                  <kbd>{entry.k}</kbd>
                  <span>{entry.label}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="onboarding-dots" role="tablist" aria-label="引导步骤">
          {ONBOARDING_STEPS.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={idx === stepIndex}
              aria-label={`跳到第 ${idx + 1} 步：${item.title}`}
              className={`onboarding-dot${idx === stepIndex ? ' is-active' : ''}${idx < stepIndex ? ' is-done' : ''}`}
              onClick={() => setStepIndex(idx)}
            />
          ))}
        </div>

        <footer className="onboarding-footer">
          <Button size="xs" variant="quiet" onClick={() => onSkip?.()}>
            跳过引导
          </Button>
          <div className="onboarding-footer-right">
            {!isFirst ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              >
                上一步
              </Button>
            ) : null}
            {isLast ? (
              <>
                {onOpenCodexAgent ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => onOpenCodexAgent()}
                  >
                    打开 Codex Agent
                  </Button>
                ) : null}
                <Button size="xs" variant="primary" onClick={() => onComplete?.()}>
                  开始使用
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="primary"
                onClick={() => setStepIndex((i) => Math.min(ONBOARDING_STEPS.length - 1, i + 1))}
              >
                下一步 →
              </Button>
            )}
          </div>
        </footer>
      </section>
    </>
  );
}

export default OnboardingTour;
