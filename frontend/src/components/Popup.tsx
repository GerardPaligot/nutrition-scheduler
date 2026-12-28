import { Dialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import type { ComponentProps } from 'react';
import { backdropClass } from './ConfirmButton';

/** The frame of a dialog, which can open over another one. It cannot close while `pending`, and `onClose` does the closing. */
export function Popup({ open, title, pending, onClose, children, ...focus }:
  { open: boolean; title: string; pending: boolean; onClose(): void }
  & Pick<ComponentProps<typeof Dialog.Popup>, 'initialFocus' | 'finalFocus' | 'children'>) {
  return (
    <Dialog.Root open={open} disablePointerDismissal onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop forceRender className={backdropClass} />
        <Dialog.Popup
          {...focus}
          className="fixed top-1/2 left-1/2 z-40 flex max-h-[calc(100dvh-1.5rem)] w-[min(100%-1.5rem,36rem)] -translate-1/2 flex-col rounded-xl border border-line bg-panel shadow-xl transition-opacity duration-150 outline-none data-ending-style:opacity-0 data-starting-style:opacity-0"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line py-1.5 pr-2 pl-5">
            <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
            <Dialog.Close
              disabled={pending} aria-label="Close"
              className="inline-flex size-11 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink fine:size-9"
            ><X aria-hidden="true" className="size-5" /></Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
