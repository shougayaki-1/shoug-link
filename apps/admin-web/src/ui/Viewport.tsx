import { useEffect } from 'react';
import { useColorScheme } from '@mui/material/styles';

// Inside a fixed editor/sheet, the browser's own scroll-to-focus can leave
// the field behind a sticky action bar. Scroll only the inner surface and
// only when the field would actually be obscured.
function revealField() {
  const field = document.activeElement;
  if (!field?.matches('input, textarea, select')) return;
  const panel = field.closest<HTMLElement>('.sl-detail, .sl-panel');
  if (!panel) return;
  const bounds = panel.getBoundingClientRect();
  const buttons = panel.querySelector('.sl-save, .sl-panel-actions');
  const heading = panel.querySelector('.sl-detail-heading');
  const sticks = (element: Element | null): element is Element =>
    !!element && getComputedStyle(element).position === 'sticky';
  const top = (sticks(heading) ? heading.getBoundingClientRect().bottom : bounds.top) + 12;
  // Before the form has scrolled into view the sticky footer may still be
  // below the viewport. Reserve its height at the destination as well.
  const actions = sticks(buttons) ? buttons.getBoundingClientRect() : undefined;
  const bottom = (actions ? Math.min(bounds.bottom - actions.height, actions.top) : bounds.bottom) - 10;
  const input = (field.closest('.MuiTextField-root') ?? field).getBoundingClientRect();
  if (bottom <= top) return;
  if (input.top < top || input.height > bottom - top) panel.scrollTop += input.top - top;
  else if (input.bottom > bottom) panel.scrollTop += input.bottom - bottom;
}

// The layout viewport need not shrink when iOS shows its keyboard. Position
// fixed surfaces inside the visible viewport, leaving pinch zoom to the browser.
export function Viewport() {
  const { mode, systemMode } = useColorScheme();
  useEffect(() => {
    const dark = (mode === 'system' ? systemMode : mode) === 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#131517' : '#F8FAFD');
  }, [mode, systemMode]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let frame = 0;
    function scheduleReveal() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(revealField);
    }
    function update(event?: Event) {
      if (!viewport) return;
      const keyboard = viewport.scale === 1 && innerHeight - viewport.height > 96;
      root.classList.toggle('sl-keyboard', keyboard);
      const offset = keyboard ? viewport.offsetTop : 0;
      root.style.setProperty('--sl-view-top', offset + 'px');
      root.style.setProperty('--sl-view-bottom', keyboard ? Math.max(0, innerHeight - viewport.height - offset) + 'px' : '0px');
      if (keyboard && event?.type === 'resize') scheduleReveal();
    }
    update();
    function resizingInput() {
      if (root.classList.contains('sl-keyboard')) scheduleReveal();
    }
    document.addEventListener('focusin', scheduleReveal);
    document.addEventListener('input', resizingInput);
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', scheduleReveal);
      document.removeEventListener('input', resizingInput);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.classList.remove('sl-keyboard');
      root.style.removeProperty('--sl-view-top');
      root.style.removeProperty('--sl-view-bottom');
    };
  }, []);
  return null;
}
