import { Button as BaseButton } from '@base-ui/react/button';
import { CircleAlert, RotateCw } from 'lucide-react';
import { useId, type ComponentProps, type ReactNode } from 'react';

const actionShape = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium '
  + 'transition-colors fine:min-h-9 fine:px-3 data-disabled:cursor-default data-disabled:opacity-65 [&_svg]:size-4';

const actionStyles = {
  primary: 'border-transparent bg-accent text-on-accent not-data-disabled:hover:bg-accent-hover',
  secondary: 'border-control bg-panel text-ink not-data-disabled:hover:bg-raised',
  danger: 'border-control bg-panel text-bad not-data-disabled:hover:bg-bad-soft',
};

type ActionStyle = keyof typeof actionStyles;

export function actionClass(look: ActionStyle, className = '') {
  return `${actionShape} ${actionStyles[look]} ${className}`;
}

/** Stays focusable while disabled, so that the keyboard user keeps their place during a request. */
export function Button({ look = 'secondary', className = '', type = 'button', ...props }:
  Omit<ComponentProps<typeof BaseButton>, 'className'> & { look?: ActionStyle; className?: string }) {
  return <BaseButton focusableWhenDisabled type={type} className={`cursor-pointer ${actionClass(look, className)}`} {...props} />;
}

export function LinkButton({ look = 'secondary', className = '', ...props }: ComponentProps<'a'> & { look?: ActionStyle }) {
  return <a className={actionClass(look, className)} {...props} />;
}

export function Panel({ title, actions, children, className = '', ...props }:
  Omit<ComponentProps<'section'>, 'title'> & { title?: ReactNode; actions?: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={title ? heading : undefined} className={`rounded-lg border border-line bg-panel ${className}`} {...props}>
      {title && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-1.5">
          <h2 id={heading} className="text-base font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const tones = {
  neutral: 'bg-raised text-muted',
  good: 'bg-good-soft text-good',
  warn: 'bg-warn-soft text-warn',
};

export function Status({ tone = 'neutral', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[0.8125rem]/5 font-medium ${tones[tone]}`}>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      <span>{children}</span>
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-8 text-center text-muted">{children}</p>;
}

export function Loading() {
  return <p className="appear-late px-4 py-8 text-center text-muted">Loading…</p>;
}

/** The message of a form. `role` is `alert` inside a dialog or a card, and `status` for a page. */
export function Message({ role, children }: { role: 'alert' | 'status'; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p role={role} className="flex items-start gap-2 rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

export function Fault({ message, retrying, onRetry, children }:
  { message: string; retrying?: boolean; onRetry(): void; children?: ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-bad-soft px-4 py-3 text-sm text-bad">
      <p className="min-w-0 flex-1 basis-56 wrap-anywhere">{message}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {children}
        <Button disabled={retrying} onClick={onRetry}><RotateCw aria-hidden="true" />Try again</Button>
      </div>
    </div>
  );
}
