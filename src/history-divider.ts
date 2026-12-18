const defaultWidth = 57;
const minWidth = 20;
const maxWidth = 80;
const storageKey = 'history-list-width-percent';

export function setupHistoryDivider(layout: HTMLElement, divider: HTMLElement) {
  let width = defaultWidth;
  let drag: { pointerId: number; offset: number } | undefined;

  function setWidth(percent: number) {
    width = Math.min(maxWidth, Math.max(minWidth, percent));
    layout.style.setProperty('--history-split', String(width / 100));
    divider.setAttribute('aria-valuenow', String(Math.round(width)));
  }

  function saveWidth() {
    try {
      localStorage.setItem(storageKey, String(width));
    } catch {
      // The divider still works for this session when storage is unavailable.
    }
  }

  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null && Number.isFinite(Number(saved))) setWidth(Number(saved));
  } catch {
    // CSS supplies the default width until the first adjustment.
  }

  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    const handle = divider.getBoundingClientRect();
    divider.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, offset: event.clientX - handle.left };
    layout.classList.add('resizing');
  });

  divider.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const bounds = layout.getBoundingClientRect();
    const available = bounds.width - divider.getBoundingClientRect().width;
    if (available > 0) setWidth(100 * (event.clientX - bounds.left - drag.offset) / available);
  });

  divider.addEventListener('lostpointercapture', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = undefined;
    layout.classList.remove('resizing');
    saveWidth();
  });

  divider.addEventListener('dblclick', () => {
    setWidth(defaultWidth);
    saveWidth();
  });

  divider.addEventListener('keydown', event => {
    switch (event.key) {
      case 'ArrowLeft': setWidth(width - 2); break;
      case 'ArrowRight': setWidth(width + 2); break;
      case 'Home': setWidth(minWidth); break;
      case 'End': setWidth(maxWidth); break;
      default: return;
    }
    event.preventDefault();
    saveWidth();
  });
}
