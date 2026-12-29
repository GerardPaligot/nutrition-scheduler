import { Checkbox } from '@base-ui/react/checkbox';
import { NumberField } from '@base-ui/react/number-field';
import { Select } from '@base-ui/react/select';
import { Check, ChevronDown, Minus, Plus } from 'lucide-react';
import { createContext, useContext, useId, type ComponentProps, type FormEvent, type ReactNode, type Ref } from 'react';
import { maximumPortions } from '../scripts/planner-model';

/** Fields are read-only during a request. A disabled field would lose the keyboard focus. */
const Pending = createContext(false);

/**
 * `check` returns the problem that the browser cannot report in view, because Base UI keeps some values in hidden inputs.
 * The browser then reports the problems of the native fields.
 */
export function Form({ pending, check, onProblem, onSave, children, ...props }:
  Omit<ComponentProps<'form'>, 'onSubmit'> & {
    pending: boolean; check?(): string; onProblem?(problem: string): void; onSave(): void;
  }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const problem = check?.() ?? '';
    onProblem?.(problem);
    if (!problem && event.currentTarget.reportValidity()) onSave();
  }
  return <form noValidate onSubmit={submit} {...props}><Pending value={pending}>{children}</Pending></form>;
}

export function Field({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={`grid min-w-0 content-start gap-1.5 ${className}`}>
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

export function TextInput({ label, className, ...props }: ComponentProps<'input'> & { label: string }) {
  const pending = useContext(Pending);
  return <Field label={label} className={className}><input className="field-box" readOnly={pending} {...props} /></Field>;
}

export function DateInput(props: Omit<ComponentProps<typeof TextInput>, 'type'>) {
  return <TextInput type="date" min="0001-01-01" max="9999-12-31" required {...props} />;
}

export function TextArea({ label, className, ...props }: ComponentProps<'textarea'> & { label: string }) {
  const pending = useContext(Pending);
  return <Field label={label} className={className}><textarea className="field-box field-sizing-content resize-y py-2" readOnly={pending} {...props} /></Field>;
}

const step = 'flex w-11 shrink-0 cursor-pointer items-center justify-center text-muted hover:bg-raised hover:text-ink fine:w-9 '
  + 'data-disabled:cursor-default data-disabled:opacity-50 [&_svg]:size-4';

/** Text that the number field accepts, whether or not it is a number. It refuses other text and keeps what it shows. */
const acceptedText = /^[\d .,+\-−–]*$/;

/**
 * A whole number of portions. The form checks the range, so that the field never replaces what the user typed.
 * The locale reads a comma as a decimal mark. With `en`, Base UI drops the comma and turns 2,5 into 25.
 */
export function PortionsInput({ label, value, onChange }:
  { label: string; value: number | null; onChange(value: number | null): void }) {
  const id = useId();
  const pending = useContext(Pending);
  const name = label.charAt(0).toLowerCase() + label.slice(1);
  return (
    <NumberField.Root
      id={id} value={value} onValueChange={(next) => onChange(next)} readOnly={pending}
      min={1} max={maximumPortions} step={1} allowOutOfRange required locale="fr" format={{ useGrouping: false }}
      className="grid min-w-0 content-start gap-1.5"
    >
      <label htmlFor={id} className="field-label">{label}</label>
      <NumberField.Group className="flex max-w-56 overflow-hidden rounded-md border border-control bg-panel focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--focus)">
        <NumberField.Decrement disabled={value === null} aria-label={`Decrease ${name}`} className={`${step} border-r border-line`}><Minus aria-hidden="true" /></NumberField.Decrement>
        <NumberField.Input
          // Base UI does not report text without a number, such as a comma, and the old value would be saved.
          // This handler runs first, so a text with a number replaces the null in the same event.
          onChange={(event) => { if (!pending && acceptedText.test(event.target.value)) onChange(null); }}
          className="min-h-11 w-full min-w-0 bg-transparent px-3 text-base tabular-nums outline-none read-only:text-muted fine:min-h-[calc(2.25rem-2px)] fine:text-sm"
        />
        <NumberField.Increment aria-label={`Increase ${name}`} className={`${step} border-l border-line`}><Plus aria-hidden="true" /></NumberField.Increment>
      </NumberField.Group>
    </NumberField.Root>
  );
}

export interface Option { value: string; label: string }

export function Choice({ label, options, value, onChange, placeholder, triggerRef, className = '' }: {
  label: string; options: readonly Option[]; value: string | null; onChange(value: string): void;
  placeholder?: string; triggerRef?: Ref<HTMLButtonElement>; className?: string;
}) {
  const pending = useContext(Pending);
  return (
    <div className={`grid min-w-0 content-start gap-1.5 ${className}`}>
      <Select.Root items={options} value={value} readOnly={pending} required onValueChange={(next) => { if (next !== null) onChange(next); }}>
        <Select.Label className="field-label">{label}</Select.Label>
        <Select.Trigger ref={triggerRef} className="field-box flex cursor-pointer items-center justify-between gap-2 py-1.5 text-left">
          <Select.Value placeholder={placeholder} className="min-w-0 wrap-anywhere data-placeholder:text-muted" />
          <Select.Icon><ChevronDown aria-hidden="true" className="size-4 text-muted" /></Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner alignItemWithTrigger={false} sideOffset={4} collisionPadding={8} className="z-50 outline-none">
            <Select.Popup className="max-h-(--available-height) max-w-(--available-width) min-w-(--anchor-width) overflow-y-auto rounded-md border border-line bg-panel p-1 shadow-lg outline-none">
              <Select.List>
                {options.map((option) => (
                  <Select.Item
                    key={option.value} value={option.value}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-base outline-none data-highlighted:bg-selected fine:min-h-8 fine:text-sm"
                  >
                    <span className="size-4 shrink-0"><Select.ItemIndicator><Check aria-hidden="true" className="size-4 text-accent" /></Select.ItemIndicator></span>
                    <Select.ItemText className="min-w-0 wrap-anywhere">{option.label}</Select.ItemText>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

/**
 * `large` suits a screen that is used while cooking. Its margin keeps a focused box above the controls at the bottom.
 * `name` replaces the label for a screen reader when two boxes have the same one. It must contain the label.
 */
export function CheckInput({ label, name, checked, onChange, large = false }:
  { label: string; name?: string; checked: boolean; onChange(checked: boolean): void; large?: boolean }) {
  const pending = useContext(Pending);
  return (
    <label className={`flex min-w-0 cursor-pointer items-center ${large ? 'min-h-14 gap-4 text-xl' : 'min-h-11 gap-2.5 text-sm fine:min-h-8'}`}>
      <Checkbox.Root
        aria-label={name} checked={checked} readOnly={pending} onCheckedChange={(next) => onChange(next)}
        className={`flex shrink-0 items-center justify-center rounded border border-control bg-panel data-checked:border-accent data-checked:bg-accent ${large ? 'size-8 scroll-mb-28 md:scroll-mb-6' : 'size-5 fine:size-4.5'}`}
      >
        <Checkbox.Indicator className="text-on-accent"><Check aria-hidden="true" className={large ? 'size-6' : 'size-3.5'} strokeWidth={3} /></Checkbox.Indicator>
      </Checkbox.Root>
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </label>
  );
}
