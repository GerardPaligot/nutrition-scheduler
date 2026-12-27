import { AlertDialog } from '@base-ui/react/alert-dialog';
import type { ReactNode } from 'react';
import { Button } from './ui';

export const backdropClass = 'fixed inset-0 z-40 bg-black/50 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0';

/** Asks before a removal. The parent then shows the progress and the error, because the question closes first. */
export function ConfirmButton({ action, label, children, question, detail, disabled, onConfirm }: {
  action: string; label?: string; children?: ReactNode; question: string; detail?: string; disabled?: boolean; onConfirm(): void;
}) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger disabled={disabled} aria-label={label} render={<Button look="danger">{children ?? action}</Button>} />
      <AlertDialog.Portal>
        <AlertDialog.Backdrop forceRender className={backdropClass} />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-40 grid w-[min(100%-1.5rem,26rem)] -translate-1/2 gap-3 rounded-xl border border-line bg-panel p-5 shadow-xl outline-none">
          <AlertDialog.Title className="text-base font-semibold wrap-anywhere">{question}</AlertDialog.Title>
          {detail && <AlertDialog.Description className="text-sm text-muted">{detail}</AlertDialog.Description>}
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close render={<Button>Cancel</Button>} />
            <AlertDialog.Close render={<Button look="danger" onClick={onConfirm}>{action}</Button>} />
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
