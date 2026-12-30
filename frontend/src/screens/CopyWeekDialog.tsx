import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';
import { CheckInput, Form } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Popup } from '../components/Popup';
import { Button, Empty, Message, Status } from '../components/ui';
import { queries, useSave } from '../data';
import { errorMessage, isOutdated } from '../scripts/api';
import { portionLabel } from '../scripts/batch-model';
import { copySlots, mealCount, toCopyRequest, type CopyableMeal } from '../scripts/copy-model';
import { addDays, dayLabel, weekLabel, type PlannedWeek } from '../scripts/planner-model';

/** `opening` counts the times the dialog opened, so that each one starts with every meal of the week before. */
export function CopyWeekDialog({ open, opening, week, opener, onClose, onCopied }: {
  open: boolean; opening: number; week: PlannedWeek; opener: RefObject<HTMLButtonElement | null>;
  onClose(): void; onCopied(count: number): void;
}) {
  const save = useSave('meal');
  const start = useRef<HTMLButtonElement>(null);

  function close() {
    save.reset();
    onClose();
  }

  return (
    <Popup open={open} title="Copy an earlier week" pending={save.isPending} initialFocus={start} finalFocus={opener} onClose={close}>
      <CopyForm key={opening} {...{ open, week, save, start }} onCancel={close} onDone={(count) => { onCopied(count); close(); }} />
    </Popup>
  );
}

function CopyForm({ open, week, save, start, onCancel, onDone }: {
  open: boolean; week: PlannedWeek; save: ReturnType<typeof useSave>; start: RefObject<HTMLButtonElement | null>;
  onCancel(): void; onDone(count: number): void;
}) {
  const client = useQueryClient();
  // Counted in weeks, so that the dates follow another first day of the week.
  const [weeksBack, setWeeksBack] = useState(1);
  const from = addDays(week.weekStart, -7 * weeksBack);
  const [leftOut, setLeftOut] = useState<number[]>([]);
  const preview = useQuery(queries.copyPreview(from, week.weekStart));
  const request = preview.data && toCopyRequest(preview.data, leftOut);
  const count = request?.meals.length ?? 0;
  const pending = save.isPending;
  // The form still takes clicks while the dialog fades out, and a second one would copy the week again.
  // A preview that is loading again can have old versions, which the server refuses.
  const ready = open && count > 0 && !pending && !preview.isFetching;

  function move(weeks: number) {
    setWeeksBack(weeksBack + weeks);
    setLeftOut([]);
    save.reset();
  }

  function copy() {
    if (ready) save.mutate({ path: '/planner/copy', method: 'POST', body: request }, { onSuccess: () => onDone(count) });
  }

  function reload() {
    void preview.refetch();
    void client.invalidateQueries({ queryKey: ['planner'] });
    save.reset();
    // The button that was used goes away with the message.
    start.current?.focus();
  }

  return (
    // The height does not follow the number of meals, so that the week buttons stay in place.
    <Form pending={pending} onSave={copy} className="flex h-136 min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3">
        <Button ref={start} aria-label="Earlier week" className="max-sm:px-3" disabled={pending} onClick={() => move(1)}>
          <ChevronLeft aria-hidden="true" /><span className="max-sm:hidden">Earlier week</span>
        </Button>
        <p role="status" className="text-center text-sm font-medium">{weekLabel(preview.data?.from ?? from)}</p>
        <Button aria-label="Later week" className="max-sm:px-3" disabled={pending || weeksBack === 1} onClick={() => move(-1)}>
          <span className="max-sm:hidden">Later week</span><ChevronRight aria-hidden="true" />
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto p-5">
        <Loaded query={preview}>
          {(data) => data.meals.length === 0 ? <Empty>No meals were planned this week.</Empty> : copySlots(data).map((slot) => (
            <section key={slot.label} aria-label={slot.label}>
              <h3 className="text-sm font-semibold">{slot.label}</h3>
              {slot.planned.length > 0 && <p className="text-sm text-muted wrap-anywhere">Already planned: {slot.planned.join(', ')}</p>}
              <ul className="divide-y divide-line">
                {slot.meals.map((meal) => (
                  <CopyableItem
                    key={meal.id} meal={meal} checked={!leftOut.includes(meal.id)}
                    onChange={(checked) => setLeftOut((ids) => checked ? ids.filter((id) => id !== meal.id) : [...ids, meal.id])}
                  />
                ))}
              </ul>
            </section>
          ))}
        </Loaded>
      </div>
      <div className="grid gap-3 border-t border-line px-5 py-3">
        <Message role="alert">{save.isError && errorMessage(save.error)}</Message>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={!ready}>{count > 0 ? `Copy ${mealCount(count)}` : 'Copy meals'}</Button>
          <Button disabled={pending} onClick={onCancel}>Cancel</Button>
          {isOutdated(save.error) && <Button onClick={reload}>Reload meals</Button>}
        </div>
      </div>
    </Form>
  );
}

function CopyableItem({ meal, checked, onChange }: { meal: CopyableMeal; checked: boolean; onChange(checked: boolean): void }) {
  const { recipeId, recipeName, diners, portions, batch } = meal;
  return (
    <li className="py-1.5 text-sm wrap-anywhere">
      {recipeId === null ? <p className="py-1.5">{recipeName}</p> : <CheckInput label={recipeName} checked={checked} onChange={onChange} />}
      <div className={recipeId === null ? '' : 'pl-7.5'}>
        <p>{diners.map((diner) => diner.name).join(', ')}</p>
        <p className="text-muted">{portionLabel(portions)}</p>
        {recipeId === null ? (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1"><Status tone="warn">Cannot be copied</Status>No saved recipe has this name.</p>
        ) : batch && (
          <p className="text-muted">
            New batch · {dayLabel(batch.cookDate)}{batch.fixedYield !== null && ` · Fixed yield: ${portionLabel(batch.fixedYield)}`}
          </p>
        )}
      </div>
    </li>
  );
}
