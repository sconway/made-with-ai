/**
 * Before/after compare — drag divider.
 *
 * Replaces a "Show Original Image" checkbox. Two reasons:
 *
 * 1. Continuity. decoraityourspace.com sells the product with a drag divider.
 *    Someone who just used it there and then meets a checkbox in the app has
 *    been handed a different, worse tool for the same job.
 * 2. Direct manipulation. Comparing two images is a spatial task. A checkbox
 *    forces you to hold both states in memory; a divider lets you put the edge
 *    exactly where the sofa used to be.
 *
 * Works with pointer, touch, and keyboard (arrows / Home / End), and exposes a
 * slider role so the position is announced.
 *
 * Either side can be any version, not just the original: the "before" label
 * is a button that asks for another one (a `compare-pick` event on the
 * container; the app answers with a menu), and setCompareLabels names the two
 * sides. It's disabled until the app says there's something to pick.
 */

const CLIP_VAR = '--compare-position';

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function setPosition(container, percent) {
  const value = clamp(percent, 0, 100);
  container.style.setProperty(CLIP_VAR, `${value}%`);
  const handle = container.querySelector('.compare-handle');
  if (handle) {
    handle.setAttribute('aria-valuenow', String(Math.round(value)));
  }
  container._comparePosition = value;
}

function getPosition(container) {
  return typeof container._comparePosition === 'number' ? container._comparePosition : 50;
}

function positionFromEvent(container, clientX) {
  const rect = container.getBoundingClientRect();
  if (!rect.width) return 50;
  return ((clientX - rect.left) / rect.width) * 100;
}

/** Is the press on the divider: its grip, or the finger-wide strip along its line (.compare-handle::before)? */
function onDivider(container, e) {
  return !!e.target.closest('.compare-handle');
}

/**
 * Upgrade one reveal container into a compare control.
 * Idempotent — safe to call on re-render.
 */
export function enhanceCompare(container) {
  if (!container || container.dataset.compareReady === 'true') return;
  const original = container.querySelector('.original-image');
  const generated = container.querySelector('.generated-image');
  if (!original || !generated) return;

  container.dataset.compareReady = 'true';
  container.classList.add('compare-container');

  // Handle + labels
  const handle = document.createElement('div');
  handle.className = 'compare-handle';
  handle.tabIndex = 0;
  handle.setAttribute('role', 'slider');
  handle.setAttribute('aria-label', 'Compare original and redesigned room');
  handle.setAttribute('aria-valuemin', '0');
  handle.setAttribute('aria-valuemax', '100');
  handle.setAttribute('aria-valuenow', '50');
  handle.innerHTML = '<span class="compare-handle-grip" aria-hidden="true"></span>';

  // The before label sits in a 44px button (a finger-sized target that
  // looks like the label), which asks for another version to compare with.
  const beforeLabel = document.createElement('button');
  beforeLabel.type = 'button';
  beforeLabel.className = 'compare-pick';
  beforeLabel.disabled = true;
  beforeLabel.setAttribute('aria-haspopup', 'menu');
  beforeLabel.setAttribute('aria-expanded', 'false');
  beforeLabel.innerHTML = '<span class="compare-label compare-label--before"><span class="compare-label-text">Before</span><span class="compare-label-caret" aria-hidden="true"></span></span>';
  beforeLabel.addEventListener('click', () => {
    container.dispatchEvent(new CustomEvent('compare-pick', { bubbles: true, detail: { button: beforeLabel } }));
  });

  const afterLabel = document.createElement('span');
  afterLabel.className = 'compare-label compare-label--after';
  afterLabel.innerHTML = '<span class="compare-label-text">After</span>';

  container.append(beforeLabel, afterLabel, handle);
  setPosition(container, 50);
  const labels = container._compareLabels;
  if (labels) setCompareLabels(container, labels);
  enhanceHooks.forEach((fn) => fn(container));

  // ── Pointer dragging ──
  // One finger at a time: the one that started the drag moves the divider,
  // wherever it wanders up or down, until it lifts. The browser doesn't take
  // the gesture over to scroll (touch-action: none on the handle, and on the
  // whole photo wherever the results view has nothing to scroll), which used
  // to cancel the drag the moment a finger drifted down.
  let dragId = null;

  const onDown = (e) => {
    // Ignore clicks on the labels, and on Shop's markers (src/shopPieces.js).
    if (e.target.closest('.compare-label, .compare-pick, .piece-marker')) return;
    if (dragId !== null) return; // a second finger mid-drag
    if (e.button > 0) return;    // not a right click
    // Where the photo is also where you select and brush ([data-tap-select]
    // on an ancestor), only the handle or the line moves the divider: any
    // other press is left alone, for the app.
    if (container.closest('[data-tap-select]') && !onDivider(container, e)) return;
    dragId = e.pointerId;
    container.classList.add('is-dragging');
    try { container.setPointerCapture?.(e.pointerId); } catch { /* pointer already gone */ }
    // Grabbed by the line or handle: it doesn't jump to the finger, it follows it.
    if (!container.closest('[data-tap-select]')) setPosition(container, positionFromEvent(container, e.clientX));
    e.preventDefault();
  };

  const onMove = (e) => {
    if (e.pointerId !== dragId) return;
    e.preventDefault();
    setPosition(container, positionFromEvent(container, e.clientX));
  };

  const onUp = (e) => {
    if (e.pointerId !== dragId) return;
    dragId = null;
    container.classList.remove('is-dragging');
    try {
      if (container.hasPointerCapture?.(e.pointerId)) container.releasePointerCapture(e.pointerId);
    } catch { /* pointer already gone */ }
  };

  container.addEventListener('pointerdown', onDown);
  container.addEventListener('pointermove', onMove);
  container.addEventListener('pointerup', onUp);
  container.addEventListener('pointercancel', onUp);
  // Some browsers drop the capture without a pointerup: the drag ends there too.
  container.addEventListener('lostpointercapture', onUp);

  // ── Keyboard ──
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 2;
    const current = getPosition(container);
    switch (e.key) {
      // The ARIA slider pattern: Up and Right both increase, Page keys jump.
      case 'ArrowLeft':
      case 'ArrowDown':  setPosition(container, current - step); break;
      case 'ArrowRight':
      case 'ArrowUp':    setPosition(container, current + step); break;
      case 'PageDown':   setPosition(container, current - 10); break;
      case 'PageUp':     setPosition(container, current + 10); break;
      case 'Home':       setPosition(container, 0); break;
      case 'End':        setPosition(container, 100); break;
      default: return;
    }
    e.preventDefault();
  });

  // Double-tap/click snaps back to centre
  container.addEventListener('dblclick', (e) => {
    if (container.closest('[data-tap-select]') && !onDivider(container, e)) return;
    setPosition(container, 50);
  });
}

const enhanceHooks = [];

/** Run `fn(container)` each time a container is (re)made a compare control. */
export function onCompareEnhanced(fn) {
  enhanceHooks.push(fn);
}

/**
 * Name the two sides ("v1" and "v3", or "Before" and "After"), and say
 * whether the before side can be changed. Kept on the container, so labels
 * made later (it isn't enhanced yet) get them too.
 * @param {HTMLElement} container
 * @param {{ before: string, after: string, canPick?: boolean, pickLabel?: string }} labels
 */
export function setCompareLabels(container, labels) {
  if (!container) return;
  container._compareLabels = labels;
  const pick = container.querySelector('.compare-pick');
  const after = container.querySelector('.compare-label--after');
  if (pick) {
    pick.querySelector('.compare-label-text').textContent = labels.before;
    pick.disabled = !labels.canPick;
    if (labels.pickLabel) pick.setAttribute('aria-label', labels.pickLabel);
    else pick.removeAttribute('aria-label');
  }
  if (after) after.querySelector('.compare-label-text').textContent = labels.after;
  container.querySelector('.compare-handle')?.setAttribute('aria-label', `Compare ${labels.before} and ${labels.after}`.replace(/\bBefore and After\b/, 'original and redesigned room'));
}

/** Enhance every compare container currently on the page. */
export function refreshCompare(root = document) {
  root.querySelectorAll('.image-reveal-container:not(.reveal-loading)').forEach(enhanceCompare);
}

/**
 * Watch for design cards being (re)rendered and upgrade them automatically, so
 * the generation code paths didn't need to change.
 */
export function initCompare() {
  const observer = new MutationObserver(() => refreshCompare());
  observer.observe(document.body, { childList: true, subtree: true });
  refreshCompare();
}
