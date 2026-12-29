import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

const storageKey = 'appearance';

// Relative luminance selects a readable foreground even for very pale custom colors.
function isBright(hex: string) {
  const [r, g, b] = [1, 3, 5].map(start => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179;
}

export function setupAppearance(panel: HTMLDetailsElement) {
  const root = document.documentElement;
  const modes = panel.querySelectorAll<HTMLButtonElement>('[data-mode]');
  const swatches = panel.querySelectorAll<HTMLButtonElement>('.swatches button');
  const picker = panel.querySelector<HTMLInputElement>('#custom-accent')!;
  const value = panel.querySelector<HTMLOutputElement>('#accent-value')!;
  let dark = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    dark = saved?.dark === true;
    if (/^#[0-9a-f]{6}$/i.test(saved?.accent)) picker.value = saved.accent;
  } catch {
    // Invalid or unavailable settings fall back to the initial controls.
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ dark, accent: picker.value }));
    } catch {
      // Keep the current session usable when storage is unavailable.
    }
  }

  function applyMode() {
    const mode = dark ? 'dark' : 'light';
    root.dataset.theme = mode;
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    if (isTauri()) void getCurrentWindow().setTheme(mode).catch(console.warn);
  }

  function applyAccent() {
    const accent = picker.value;
    root.style.setProperty('--theme-color', accent);
    root.classList.toggle('bright-accent', isBright(accent));
    value.value = accent.toUpperCase();
    for (const button of swatches) button.setAttribute('aria-pressed', String(button.value === accent));
  }

  for (const button of modes) {
    button.addEventListener('click', () => {
      dark = button.dataset.mode === 'dark';
      applyMode();
      save();
    });
  }
  for (const button of swatches) {
    button.style.backgroundColor = button.value;
    button.addEventListener('click', () => {
      picker.value = button.value;
      applyAccent();
      save();
    });
  }
  picker.addEventListener('input', applyAccent);
  picker.addEventListener('change', save);
  applyMode();
  applyAccent();
}
