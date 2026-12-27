import { useEffect } from 'react';
import { useColorScheme } from '@mui/material/styles';

// Native scroll-to-focus can leave a field behind the keyboard or sticky
// actions. For an editor or sheet only move its own scroll surface.
function revealField() {
  const field = document.activeElement;
  if (!field?.matches('input, textarea, select')) return;
  const panel = field.closest<HTMLElement>('.sl-detail, .sl-panel');
  if (!panel) {
    // Returning to portrait can leave half of the inline field above the
    // screen when Safari retains its landscape keyboard pan.
    const row = field.closest('.sl-search, .sl-create-line, .sl-password');
    const viewport = window.visualViewport;
    if (row && viewport && document.documentElement.classList.contains('sl-keyboard') &&
        getComputedStyle(row).position !== 'fixed' && field.getBoundingClientRect().top < viewport.offsetTop) {
      field.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    return;
  }
  const bounds = panel.getBoundingClientRect();
  const buttons = panel.querySelector('.sl-save, .sl-panel-actions');
  const heading = panel.querySelector('.sl-detail-heading');
  const sticks = (element: Element | null): element is Element =>
    !!element && getComputedStyle(element).position === 'sticky';
  // With only a single row available, align the input itself (not its
  // helper text) with the action alongside it.
  const stickyButtons = sticks(buttons) ? buttons : null;
  const inset = stickyButtons && parseFloat(getComputedStyle(stickyButtons).top);
  if (inset !== null && Number.isFinite(inset)) {
    const input = (field.closest('.MuiInputBase-root') ?? field).getBoundingClientRect();
    panel.scrollTop += input.top - bounds.top - inset;
    return;
  }
  const top = (sticks(heading) ? heading.getBoundingClientRect().bottom : bounds.top) + 12;
  // Before the form has scrolled into view the sticky footer may still be
  // below the viewport. Reserve its height at the destination as well.
  const actions = stickyButtons?.getBoundingClientRect();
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
      // Safari can report a negative height with the landscape tab bar
      // and software keyboard both visible. Keep one tappable row.
      const height = Math.max(44, viewport.height);
      // Safari may shrink innerHeight as it pans to a landscape input.
      const compact = height < 208 && viewport.height < innerHeight;
      const keyboard = viewport.scale === 1 && (compact || innerHeight - height > 96);
      root.classList.toggle('sl-keyboard', keyboard);
      root.classList.toggle('sl-low-viewport', keyboard && compact);
      const offset = keyboard ? viewport.offsetTop : 0;
      root.style.setProperty('--sl-view-top', offset + 'px');
      root.style.setProperty('--sl-view-height', height + 'px');
      root.style.setProperty('--sl-view-bottom', keyboard ? Math.max(0, innerHeight - height - offset) + 'px' : '0px');
      if (keyboard && (event?.type === 'resize' || compact)) scheduleReveal();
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
      root.classList.remove('sl-keyboard', 'sl-low-viewport');
      root.style.removeProperty('--sl-view-top');
      root.style.removeProperty('--sl-view-height');
      root.style.removeProperty('--sl-view-bottom');
    };
  }, []);
  return null;
}
