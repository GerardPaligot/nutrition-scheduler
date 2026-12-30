import { useQueries, useQuery } from '@tanstack/react-query';
import { ArrowDown, Copy, Moon, Pencil, Plus, Sun } from 'lucide-react';
import { useRef, useState } from 'react';
import { Loaded } from '../components/Loaded';
import { Button, Fault, Status } from '../components/ui';
import { useWeekStart, WeekHeading } from '../components/WeekHeading';
import { queries } from '../data';
import { errorMessage } from '../scripts/api';
import { cookingRoute, mealWarnings, portionLabel, type Batch } from '../scripts/batch-model';
import { mealCount } from '../scripts/copy-model';
import {
  cookingWeeks, dayLabel, mealSlots, weekDates, weekRoute, type MealAssignment, type MealSlot, type PlannedWeek,
} from '../scripts/planner-model';
import { CopyWeekDialog } from './CopyWeekDialog';
import { addMealId, editMealId, MealDialog, type OpenedMeal } from './MealDialog';

export function Planner({ week: date }: { week?: string }) {
  const week = useQuery(queries.planner(date));
  // A meal does not say whether its batch is short. Load only the weeks in which these batches are cooked.
  const cooking = useQueries({ queries: (week.data ? cookingWeeks(week.data) : []).map((first) => queries.cooking(first)) });
  const failed = cooking.filter((query) => query.isError);
  const start = useWeekStart(date, week.data?.weekStart);
  return (
    <section aria-labelledby="planner-heading" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <WeekHeading id="planner-heading" title="Weekly plan" navigation="Week navigation" start={start} route={weekRoute} home="planner" />
      {failed.length > 0 && (
        <Fault
          message={`Warnings about missing portions could not load. ${errorMessage(failed[0].error)}`}
          retrying={failed.some((query) => query.isFetching)} onRetry={() => failed.forEach((query) => void query.refetch())}
        />
      )}
      {/* The key is the date of the address, because another first day of the week must not close an open form. */}
      <Loaded query={week}>{(data) => <Week key={date ?? 'current'} week={data} batches={cooking.flatMap((query) => query.data?.batches ?? [])} />}</Loaded>
    </section>
  );
}

function Week({ week, batches }: { week: PlannedWeek; batches: Batch[] }) {
  const [opened, setOpened] = useState<OpenedMeal>();
  const [open, setOpen] = useState(false);
  const [copying, setCopying] = useState({ open: false, opening: 0 });
  const copyButton = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<{ text: string; movedTo?: string }>();
  const dates = weekDates(week.weekStart);

  function edit(date: string, slot: MealSlot, meal?: MealAssignment) {
    setOpened((previous) => ({ opening: (previous?.opening ?? 0) + 1, date, slot, meal }));
    setOpen(true);
  }

  /** Today can be several screens down on a phone. */
  function goToToday() {
    const today = document.getElementById(dayId(week.today));
    today?.focus({ preventScroll: true });
    today?.scrollIntoView({ block: 'start' });
  }

  return (
    <>
      {notice && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-good-soft px-4 py-2">
          <span role="status">{notice.text}</span>
          {notice.movedTo && <a className="text-link inline-flex min-h-11 items-center fine:min-h-0" href={`#${weekRoute(notice.movedTo)}`}>Open destination week</a>}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {dates.includes(week.today) && (
          <Button className="flex-1 md:hidden" onClick={goToToday}><ArrowDown aria-hidden="true" />Go to today</Button>
        )}
        <Button ref={copyButton} className="flex-1 md:flex-none" onClick={() => setCopying(({ opening }) => ({ open: true, opening: opening + 1 }))}>
          <Copy aria-hidden="true" />Copy an earlier week
        </Button>
      </div>
      <div className="grid gap-3">
        {dates.map((date) => (
          <Day
            key={date} date={date} today={date === week.today} batches={batches} onEdit={edit}
            meals={week.meals.filter((meal) => meal.date === date)}
          />
        ))}
      </div>
      {opened && (
        <MealDialog
          open={open} opened={opened} week={week} onClose={() => setOpen(false)}
          onSaved={(date) => setNotice(date && !dates.includes(date) ? { text: `Meal scheduled for ${dayLabel(date)}.`, movedTo: date } : undefined)}
        />
      )}
      <CopyWeekDialog
        {...copying} week={week} opener={copyButton} onClose={() => setCopying(({ opening }) => ({ open: false, opening }))}
        onCopied={(count) => setNotice({ text: `${mealCount(count)} copied.` })}
      />
    </>
  );
}

const dayId = (date: string) => `day-${date}`;

type Edit = (date: string, slot: MealSlot, meal?: MealAssignment) => void;

function Day({ date, today, meals, batches, onEdit }:
  { date: string; today: boolean; meals: MealAssignment[]; batches: Batch[]; onEdit: Edit }) {
  const label = dayLabel(date);
  return (
    <section
      aria-label={label}
      className={`grid overflow-hidden rounded-lg border bg-panel md:grid-cols-[11rem_repeat(2,minmax(0,1fr))] ${today ? 'border-accent ring-1 ring-accent' : 'border-line'}`}
    >
      <div className={`flex items-center justify-between gap-2 border-b border-line px-4 py-2 md:flex-col md:items-start md:justify-start md:border-r md:border-b-0 md:py-3 ${today ? 'bg-selected' : 'bg-raised'}`}>
        <h3 id={dayId(date)} tabIndex={-1} className="text-sm font-semibold outline-none"><time dateTime={date} aria-current={today ? 'date' : undefined}>{label}</time></h3>
        {today && <span className="rounded bg-accent px-1.5 py-0.5 text-xs font-semibold text-on-accent">Today</span>}
      </div>
      {mealSlots.map(([slot, title]) => {
        const Icon = slot === 'LUNCH' ? Sun : Moon;
        const planned = meals.filter((meal) => meal.slot === slot);
        return (
          <section key={slot} aria-label={title} className="min-w-0 border-line px-4 py-2 not-last:border-b md:py-3 md:not-last:border-r md:not-last:border-b-0">
            <div className="flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold"><Icon aria-hidden="true" className="size-4 text-muted" />{title}</h4>
              <Button id={addMealId(date, slot)} className="-mr-2 border-transparent! bg-transparent! px-2! text-accent! hover:bg-raised!" onClick={() => onEdit(date, slot)}>
                <Plus aria-hidden="true" />Add meal
              </Button>
            </div>
            {planned.length === 0 ? <p className="pb-1 text-sm text-muted">No meal planned</p> : (
              <ul className="divide-y divide-line">
                {planned.map((meal) => <Meal key={meal.id} meal={meal} batches={batches} onEdit={onEdit} />)}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}

function Meal({ meal, batches, onEdit }: { meal: MealAssignment; batches: Batch[]; onEdit: Edit }) {
  const warnings = mealWarnings(meal, batches);
  return (
    <li className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <strong className="font-semibold">{meal.recipeName}</strong>
        <p className="text-sm">{meal.diners.map((diner) => diner.name).join(', ')}</p>
        <p className="text-sm text-muted">{portionLabel(meal.portions)}</p>
        {meal.batchId !== null && meal.cookDate !== null && (
          <a className="text-link inline-flex min-h-11 items-center text-sm fine:min-h-0" href={`#${cookingRoute(meal.cookDate, meal.batchId)}`}>
            Batch · {dayLabel(meal.cookDate)}
          </a>
        )}
        {warnings.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-1.5">{warnings.map((warning) => <Status key={warning} tone="warn">{warning}</Status>)}</p>
        )}
      </div>
      <Button id={editMealId(meal.id)} aria-label={`Edit ${meal.recipeName}`} onClick={() => onEdit(meal.date, meal.slot, meal)}>
        <Pencil aria-hidden="true" />Edit
      </Button>
    </li>
  );
}
