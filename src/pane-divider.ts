interface DividerOptions {
  axis?: 'x' | 'y';
  storageKey: string;
  minPercent: number;
  maxPercent: number;
  minPixels?: number;
}

export function setupPaneDivider(layout: HTMLElement, divider: HTMLElement, options: DividerOptions) {
  const { axis = 'x', storageKey, minPercent, maxPercent, minPixels = 0 } = options;
  const vertical = axis === 'y';
  const start = vertical ? 'top' : 'left';
  const coordinate = vertical ? 'clientY' : 'clientX';
  const sizeProperty = vertical ? '--pane-height' : '--pane-width';
  let preferredSize: number | undefined;
  let drag: { pointerId: number; offset: number } | undefined;

  function measure() {
    const bounds = layout.getBoundingClientRect();
    const handle = divider.getBoundingClientRect();
    const origin = bounds[start] + (vertical ? layout.clientTop : layout.clientLeft);
    const handleSize = vertical ? handle.height : handle.width;
    const available = (vertical ? layout.clientHeight : layout.clientWidth) - handleSize;
    if (!handleSize || available <= 0) return;
    const styles = getComputedStyle(layout);
    const firstMinimum = parseFloat(styles.getPropertyValue('--first-pane-min-height')) || 0;
    const secondMinimum = parseFloat(styles.getPropertyValue('--second-pane-min-height')) || 0;
    const maximum = Math.min(maxPercent, 100 - 100 * secondMinimum / available);
    return {
      origin,
      available,
      maximum,
      minimum: Math.min(maximum, Math.max(minPercent, 100 * Math.max(minPixels, firstMinimum) / available)),
      percent: 100 * (handle[start] - origin) / available
    };
  }

  function updateAria() {
    const sizing = measure();
    if (!sizing) return;
    divider.setAttribute('aria-valuemin', String(Math.round(sizing.minimum)));
    divider.setAttribute('aria-valuemax', String(Math.round(sizing.maximum)));
    divider.setAttribute('aria-valuenow', String(Math.round(sizing.percent)));
  }

  function setSize(percent?: number) {
    preferredSize = percent;
    if (percent === undefined) layout.style.removeProperty(sizeProperty);
    else layout.style.setProperty(sizeProperty, `calc((100% - var(--divider-width)) * ${percent / 100})`);
    updateAria();
  }

  function saveSize() {
    try {
      if (preferredSize === undefined) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(preferredSize));
    } catch {
      // The divider still works for this session when storage is unavailable.
    }
  }

  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null && Number.isFinite(Number(saved))) {
      setSize(Math.min(maxPercent, Math.max(minPercent, Number(saved))));
    }
  } catch {
    // CSS supplies the default width until the first adjustment.
  }

  const observer = new ResizeObserver(updateAria);
  observer.observe(layout);
  observer.observe(divider);
  if (divider.previousElementSibling) observer.observe(divider.previousElementSibling);

  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    const handle = divider.getBoundingClientRect();
    divider.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, offset: event[coordinate] - handle[start] };
    layout.classList.add('resizing');
  });

  divider.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const sizing = measure();
    if (!sizing) return;
    const percent = 100 * (event[coordinate] - sizing.origin - drag.offset) / sizing.available;
    setSize(Math.min(sizing.maximum, Math.max(sizing.minimum, percent)));
  });

  divider.addEventListener('lostpointercapture', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = undefined;
    layout.classList.remove('resizing');
    saveSize();
  });

  divider.addEventListener('dblclick', () => {
    setSize();
    saveSize();
  });

  divider.addEventListener('keydown', event => {
    const sizing = measure();
    if (!sizing) return;
    let percent: number;
    switch (event.key) {
      case vertical ? 'ArrowUp' : 'ArrowLeft': percent = sizing.percent - 2; break;
      case vertical ? 'ArrowDown' : 'ArrowRight': percent = sizing.percent + 2; break;
      case 'Home': percent = sizing.minimum; break;
      case 'End': percent = sizing.maximum; break;
      default: return;
    }
    event.preventDefault();
    setSize(Math.min(sizing.maximum, Math.max(sizing.minimum, percent)));
    saveSize();
  });
}
