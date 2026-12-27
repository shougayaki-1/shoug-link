import { useId, type ReactNode } from 'react';
import Dialog from '@mui/material/Dialog';
import Popover from '@mui/material/Popover';
import useMediaQuery from '@mui/material/useMediaQuery';
import { IconButton } from './Icon.tsx';

type Props = {
  title: string;
  children: ReactNode;
  close: () => void;
  anchor?: HTMLElement | null;
  open?: boolean;
  keepMounted?: boolean;
  subtitle?: string;
};

// A single set of actions for pointer, keyboard and touch. Forms with drafts
// use a stable Dialog tree when crossing a breakpoint.
export function Panel({ title, subtitle, children, close, anchor, open = true, keepMounted }: Props) {
  const heading = useId();
  const compact = useMediaQuery('(max-width: 679px), (max-height: 500px) and (pointer: coarse)');
  const content = <>
    <div className="sl-panel-heading">
      <div>
        <h2 id={heading}>{title}</h2>
        {subtitle && <span dir="ltr">{subtitle}</span>}
      </div>
      <IconButton icon="close" label="閉じる" onClick={close} />
    </div>
    {children}
  </>;
  if (anchor && !compact) {
    return <Popover open={open} anchorEl={anchor} onClose={close} transitionDuration={120}
      anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
      transformOrigin={{ horizontal: 'right', vertical: 'top' }}
      slotProps={{ paper: { role: 'dialog', 'aria-label': title, className: 'sl-panel sl-flyout' } }}>
      {content}
    </Popover>;
  }
  return <Dialog open={open} onClose={close} aria-labelledby={heading} keepMounted={keepMounted}
    transitionDuration={140} className="sl-sheet" slotProps={{ paper: { className: 'sl-panel' } }}>
    {content}
  </Dialog>;
}
