import {
  blockRatioToLine,
  clampRatio,
  computeScrollTargetFromViewport,
  computeScrollTopForAnchor,
  type BlockGeometry,
  type ScrollAlignment,
  type ScrollTarget,
} from '../domain/anchor.ts';
import { classifyLink, slugifyHeading } from '../domain/links.ts';
import { parseHostToWebviewMessage, type WebviewToHostMessage } from '../domain/messages.ts';
import { createMermaidController } from './mermaid-renderer.ts';
import { ScrollTracker } from './scroll-tracker.ts';
import './styles.css';

const STABILIZATION_MS = 450;
const SCROLL_THROTTLE_MS = 100;
const HEADING_TOP_MARGIN_PX = 16;
const COPIED_FEEDBACK_MS = 1500;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

const vscodeApi = acquireVsCodeApi();
const pageNonce =
  document.currentScript?.nonce ??
  document.querySelector<HTMLStyleElement>('style[nonce]')?.nonce ??
  '';

function postMessage(message: WebviewToHostMessage): void {
  vscodeApi.postMessage(message);
}

function parseLineAttr(value: string | undefined): number | undefined {
  if (value === undefined || value.length === 0) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseBlockLineSpan(el: HTMLElement): { startLine: number; endLine: number } | undefined {
  const startLine = parseLineAttr(el.dataset['line']);
  if (startLine === undefined) {
    return undefined;
  }
  const rawEnd = parseLineAttr(el.dataset['lineEnd']);
  const endLine = rawEnd !== undefined && rawEnd > startLine ? rawEnd : startLine + 1;
  return { startLine, endLine };
}

function collectBlockGeometries(root: HTMLElement): readonly BlockGeometry[] {
  const elements = root.querySelectorAll<HTMLElement>('[data-line]');
  const result: BlockGeometry[] = [];
  const { scrollY } = window;

  for (const el of elements) {
    const span = parseBlockLineSpan(el);
    if (span === undefined) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    const top = rect.top + scrollY;
    let bottom = rect.bottom + scrollY;
    const nested = el.querySelector<HTMLElement>('[data-line]');
    if (nested !== null) {
      const nestedTop = nested.getBoundingClientRect().top + scrollY;
      if (nestedTop >= top && nestedTop < bottom) {
        bottom = nestedTop;
      }
    }
    result.push({
      startLine: span.startLine,
      endLine: span.endLine,
      top,
      height: Math.max(0, bottom - top),
    });
  }
  return result;
}

function parseAlignment(value: string | undefined): ScrollAlignment {
  return value === 'baseline' ? 'baseline' : 'top';
}

function readInitialState(root: HTMLElement): {
  generation: number;
  documentUri: string;
  target: ScrollTarget | null;
  headingId: string | null;
} {
  const rawGen = parseLineAttr(root.dataset['generation']);
  const generation = rawGen !== undefined && rawGen >= 1 ? rawGen : 1;
  const documentUri = root.dataset['documentUri'] ?? '';
  const headingRaw = root.dataset['initialHeading'];
  const headingId = headingRaw !== undefined && headingRaw.length > 0 ? headingRaw : null;
  const line = parseLineAttr(root.dataset['initialLine']);
  if (line === undefined) {
    return { generation, documentUri, target: null, headingId };
  }
  const rawRatio = Number(root.dataset['initialRatio'] ?? '0');
  const target: ScrollTarget = {
    anchor: { line, ratio: clampRatio(rawRatio) },
    alignment: parseAlignment(root.dataset['initialAlignment']),
  };
  return { generation, documentUri, target, headingId };
}

function findHeadingElement(headingId: string): HTMLElement | null {
  return document.getElementById(headingId) ?? document.getElementById(slugifyHeading(headingId));
}

function computeScrollTop(
  root: HTMLElement,
  target: ScrollTarget | null,
  headingId: string | null,
): number | null {
  if (headingId !== null) {
    const heading = findHeadingElement(headingId);
    if (heading !== null) {
      return Math.max(
        0,
        heading.getBoundingClientRect().top + window.scrollY - HEADING_TOP_MARGIN_PX,
      );
    }
  }
  if (target !== null) {
    const blocks = collectBlockGeometries(root);
    return computeScrollTopForAnchor(blocks, target, window.innerHeight);
  }
  return null;
}

function createCopyButtonFeedback(): (button: HTMLButtonElement) => void {
  const timers = new WeakMap<HTMLButtonElement, number>();
  return (button: HTMLButtonElement): void => {
    const existing = timers.get(button);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    button.textContent = 'Copied';
    button.classList.add('is-copied');
    const timer = window.setTimeout(() => {
      button.textContent = 'Copy';
      button.classList.remove('is-copied');
      timers.delete(button);
    }, COPIED_FEEDBACK_MS);
    timers.set(button, timer);
  };
}

function computeDoubleClickLine(blockEl: HTMLElement, clientY: number): number | undefined {
  const span = parseBlockLineSpan(blockEl);
  if (span === undefined) {
    return undefined;
  }
  const rect = blockEl.getBoundingClientRect();
  const ratio = rect.height > 0 ? clampRatio((clientY - rect.top) / rect.height) : 0;
  return blockRatioToLine(span, ratio);
}

function isButtonSpaceKey(event: KeyboardEvent): boolean {
  return (
    event.key === ' ' &&
    event.target instanceof Element &&
    event.target.closest('button, a, input') !== null
  );
}

function setupReadingView(root: HTMLElement): void {
  const showCopied = createCopyButtonFeedback();
  const reportedImages = new WeakSet<HTMLImageElement>();
  const initial = readInitialState(root);
  const tracker = new ScrollTracker();

  let currentGeneration = initial.generation;
  let currentDocumentUri = initial.documentUri;
  let stabilizationTimer: number | undefined;
  let lastReportTime = 0;
  let trailingReportTimer: number | undefined;

  const messageContext = (): { readonly generation: number; readonly documentUri: string } => ({
    generation: currentGeneration,
    documentUri: currentDocumentUri,
  });

  const clearTrailingReport = (): void => {
    if (trailingReportTimer !== undefined) {
      window.clearTimeout(trailingReportTimer);
      trailingReportTimer = undefined;
    }
  };

  const clearStabilizationTimer = (): void => {
    if (stabilizationTimer !== undefined) {
      window.clearTimeout(stabilizationTimer);
      stabilizationTimer = undefined;
    }
  };

  const computeCurrentTarget = (): ScrollTarget =>
    computeScrollTargetFromViewport(
      collectBlockGeometries(root),
      window.scrollY,
      window.innerHeight,
    );

  const reportCurrentAnchor = (): void => {
    lastReportTime = Date.now();
    postMessage({ type: 'anchorChanged', ...messageContext(), target: computeCurrentTarget() });
  };

  const flushPendingTrailingReport = (): void => {
    if (trailingReportTimer !== undefined) {
      clearTrailingReport();
      reportCurrentAnchor();
    }
  };

  const scrollToY = (top: number): void => {
    const prevY = window.scrollY;
    window.scrollTo({ top, behavior: 'instant' });
    tracker.recordProgrammaticScroll(prevY, window.scrollY);
  };

  const realignLocked = (): void => {
    if (!tracker.canRealign()) {
      return;
    }
    const top = computeScrollTop(root, tracker.lockedTarget, tracker.lockedHeadingId);
    if (top !== null) {
      scrollToY(top);
      if (tracker.lockedHeadingId !== null) {
        reportCurrentAnchor();
      }
    }
  };

  const applyScrollTarget = (target: ScrollTarget | null, headingId: string | null): void => {
    clearTrailingReport();
    clearStabilizationTimer();
    tracker.beginNavigation(target, headingId, window.scrollY);
    stabilizationTimer = window.setTimeout(() => {
      stabilizationTimer = undefined;
      if (tracker.finishStabilization()) {
        reportCurrentAnchor();
      }
    }, STABILIZATION_MS);

    const top = computeScrollTop(root, target, headingId);
    if (top !== null) {
      scrollToY(top);
      if (headingId !== null) {
        reportCurrentAnchor();
      }
      window.requestAnimationFrame(() => {
        realignLocked();
      });
    } else if (headingId !== null) {
      scrollToY(0);
    }
  };

  const mermaidController = createMermaidController(root, {
    nonce: pageNonce,
    onAfterRender: realignLocked,
  });

  const cancelStabilization = (): void => {
    clearStabilizationTimer();
    tracker.cancelStabilization();
  };

  const handleImageLoaded = (img: HTMLImageElement): void => {
    if (reportedImages.has(img)) {
      return;
    }
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      reportedImages.add(img);
      const key = img.dataset['imageKey'];
      if (key !== undefined && key.length > 0) {
        postMessage({
          type: 'imageSize',
          ...messageContext(),
          key,
          width: img.naturalWidth,
          height: img.naturalHeight,
        });
      }
      realignLocked();
    }
  };

  const attachImageListeners = (): void => {
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      if (img.complete && img.naturalWidth > 0) {
        handleImageLoaded(img);
        continue;
      }
      img.addEventListener(
        'load',
        () => {
          handleImageLoaded(img);
        },
        { once: true },
      );
    }
  };

  const handleClick = (event: MouseEvent): void => {
    const eventTarget = event.target;
    if (!(eventTarget instanceof Element)) {
      return;
    }

    const checkbox = eventTarget.closest<HTMLInputElement>('.md-task-checkbox');
    if (checkbox !== null) {
      event.preventDefault();
      return;
    }

    const copyButton = eventTarget.closest<HTMLButtonElement>('.md-copy-button');
    if (copyButton !== null) {
      const code = copyButton.closest('.md-code-block')?.querySelector('pre > code');
      postMessage({ type: 'copyCode', ...messageContext(), text: code?.textContent ?? '' });
      showCopied(copyButton);
      return;
    }

    const link = eventTarget.closest<HTMLAnchorElement>('a[href]');
    if (link === null) {
      return;
    }
    event.preventDefault();
    const rawHref = link.getAttribute('href') ?? '';
    const classified = classifyLink(rawHref);
    if (classified.kind === 'fragment') {
      const targetEl = findHeadingElement(classified.fragment);
      if (targetEl !== null) {
        cancelStabilization();
        const top = Math.max(
          0,
          targetEl.getBoundingClientRect().top + window.scrollY - HEADING_TOP_MARGIN_PX,
        );
        scrollToY(top);
        reportCurrentAnchor();
      }
      return;
    }
    if (classified.kind !== 'ignored') {
      postMessage({ type: 'openLink', ...messageContext(), href: rawHref });
    }
  };

  const handleDoubleClick = (event: MouseEvent): void => {
    const eventTarget = event.target;
    if (!(eventTarget instanceof Element)) {
      return;
    }
    if (eventTarget.closest('button, a, input, .md-code-header') !== null) {
      return;
    }
    const blockEl = eventTarget.closest<HTMLElement>('[data-line]');
    if (blockEl === null) {
      return;
    }
    const line = computeDoubleClickLine(blockEl, event.clientY);
    if (line === undefined) {
      return;
    }
    clearTrailingReport();
    postMessage({
      type: 'doubleClickBlock',
      ...messageContext(),
      line,
      target: computeCurrentTarget(),
    });
  };

  window.addEventListener(
    'wheel',
    (event) => {
      tracker.onWheel(event.deltaY, window.scrollY);
    },
    { passive: true },
  );
  window.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0];
      if (touch !== undefined) {
        tracker.onTouchStart(touch.clientY, window.scrollY);
      }
    },
    { passive: true },
  );
  window.addEventListener(
    'touchmove',
    (event) => {
      const touch = event.touches[0];
      if (touch !== undefined) {
        tracker.onTouchMove(touch.clientY);
      }
    },
    { passive: true },
  );
  window.addEventListener(
    'touchend',
    () => {
      tracker.onTouchEnd();
    },
    { passive: true },
  );
  window.addEventListener(
    'touchcancel',
    () => {
      tracker.onTouchEnd();
    },
    { passive: true },
  );
  window.addEventListener('keydown', (event) => {
    if (SCROLL_KEYS.has(event.key) && !isButtonSpaceKey(event)) {
      tracker.onScrollKey(window.scrollY);
    }
  });
  window.addEventListener('blur', flushPendingTrailingReport);
  window.addEventListener('pagehide', flushPendingTrailingReport);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingTrailingReport();
    }
  });

  window.addEventListener(
    'scroll',
    () => {
      if (tracker.onScrollEvent(window.scrollY) !== 'user') {
        return;
      }
      clearStabilizationTimer();
      const now = Date.now();
      const elapsed = now - lastReportTime;
      if (elapsed >= SCROLL_THROTTLE_MS) {
        clearTrailingReport();
        reportCurrentAnchor();
      } else {
        trailingReportTimer ??= window.setTimeout(() => {
          trailingReportTimer = undefined;
          reportCurrentAnchor();
        }, SCROLL_THROTTLE_MS - elapsed);
      }
    },
    { passive: true },
  );

  root.addEventListener('click', handleClick);
  root.addEventListener('dblclick', handleDoubleClick);

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    const message = parseHostToWebviewMessage(event.data);
    if (message === undefined) {
      return;
    }
    if (message.type === 'scrollTo') {
      applyScrollTarget(message.target, message.headingId);
      return;
    }
    if (message.type === 'flushAnchor') {
      if (message.generation !== currentGeneration) {
        return;
      }
      clearTrailingReport();
      const target = tracker.resolveFlushTarget(computeCurrentTarget());
      lastReportTime = Date.now();
      postMessage({
        type: 'anchorFlushed',
        ...messageContext(),
        requestId: message.requestId,
        target,
      });
      return;
    }
    if (message.generation < currentGeneration) {
      return;
    }
    const savedTarget = message.preserveScroll
      ? tracker.resolvePreservedTarget(computeCurrentTarget())
      : null;

    currentGeneration = message.generation;
    currentDocumentUri = message.documentUri;
    clearTrailingReport();
    clearStabilizationTimer();
    tracker.cancelStabilization();

    root.innerHTML = message.html;
    root.classList.toggle('md-is-empty', message.isEmpty);
    postMessage({ type: 'renderAck', ...messageContext() });

    if (message.preserveScroll) {
      applyScrollTarget(savedTarget, null);
    } else {
      const nextTarget =
        message.target ??
        (message.headingId === null ? { anchor: { line: 0, ratio: 0 }, alignment: 'top' } : null);
      applyScrollTarget(nextTarget, message.headingId);
    }

    attachImageListeners();
    void mermaidController.renderBlocks();
  });

  if (initial.target !== null || initial.headingId !== null) {
    applyScrollTarget(initial.target, initial.headingId);
  }
  attachImageListeners();
  void mermaidController.renderBlocks();
  postMessage({ type: 'ready', ...messageContext() });
}

const root = document.querySelector<HTMLElement>('#md-reader-root');
if (root !== null) {
  setupReadingView(root);
}
