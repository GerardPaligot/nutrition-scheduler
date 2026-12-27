import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConfirmButton } from '../components/ConfirmButton';
import { CheckInput, DateInput, Form, PortionsInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, Message, Status } from '../components/ui';
import { WeekHeading } from '../components/WeekHeading';
import { queries, useSave } from '../data';
import { navigate, redirect } from '../route';
import { errorMessage, isOutdated } from '../scripts/api';
import { batchWarning, cookingRoute, portionLabel, type Batch, type CookingWeek } from '../scripts/batch-model';
import { dayLabel, mondayOf, portionsProblem, validPortions, weekRoute } from '../scripts/planner-model';
import { formatQuantity } from '../scripts/recipe-model';
import { useDraft, type Draft } from '../useDraft';

const headingId = 'cooking-heading';

export function Cooking({ week: date, batch: selected }: { week?: string; batch?: string }) {
  const week = useQuery(queries.cooking(date));
  const start = week.isPlaceholderData ? date && mondayOf(date) : week.data?.weekStart ?? (date && mondayOf(date));
  return (
    <section aria-labelledby={headingId} className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <WeekHeading id={headingId} title="Cooking schedule" navigation="Cooking week navigation" start={start} route={cookingRoute} home="cooking" />
      <Loaded query={week}>{(data) => (
        <BatchList key={data.weekStart} week={data} selected={selected} settled={!week.isFetching && !week.isError} />
      )}</Loaded>
    </section>
  );
}

function BatchList({ week, selected, settled }: { week: CookingWeek; selected?: string; settled: boolean }) {
  // A batch with unsaved input stays as it was when the input started, even if another device changes, cooks, or moves it.
  const [held, setHeld] = useState<Record<number, Batch>>({});
  const hold = (id: number, batch?: Batch) => setHeld(({ [id]: _, ...others }) => batch ? { ...others, [id]: batch } : others);
  const present = new Set(week.batches.map((batch) => batch.id));
  const batches = [
    ...week.batches.map((batch) => held[batch.id] ?? batch),
    ...Object.values(held).filter((batch) => !present.has(batch.id)),
  ];
  const elsewhere = selected !== undefined && settled && !batches.some((batch) => String(batch.id) === selected);
  return (
    <>
      {elsewhere && <MovedBatch key={selected} id={selected} />}
      {batches.length === 0 && (
        <div className="rounded-lg border border-line bg-panel">
          <Empty>No batches scheduled for this week. <a className="text-link" href="#planner">Plan a batch from a meal</a>.</Empty>
        </div>
      )}
      <div className="grid gap-3">
        {batches.map((batch) => (
          <BatchCard key={batch.id} batch={batch} selected={String(batch.id) === selected} today={week.today} hold={(next) => hold(batch.id, next)} />
        ))}
      </div>
    </>
  );
}

/** A link keeps the cook date it was made with. Find the week that the batch is in now. */
function MovedBatch({ id }: { id: string }) {
  const batch = useQuery(queries.batch(id));
  const route = batch.data && cookingRoute(batch.data.cookDate, batch.data.id);
  useEffect(() => {
    if (route) redirect(route);
  }, [route]);
  return <Loaded query={batch}>{() => null}</Loaded>;
}

interface PlanForm { cookDate: string; fixed: boolean; portions: number | null }
interface CookedForm { cookDate: string; cookedYield: number | null }

function BatchCard({ batch, selected, today, hold }: { batch: Batch; selected: boolean; today: string; hold(batch?: Batch): void }) {
  const client = useQueryClient();
  const card = useRef<HTMLDetailsElement>(null);
  const plan = useDraft<PlanForm>({
    cookDate: batch.cookDate, fixed: batch.fixedYield !== null, portions: batch.fixedYield ?? Math.max(1, batch.portions.yield),
  });
  const cooked = useDraft<CookedForm>({ cookDate: batch.cookDate <= today ? batch.cookDate : today, cookedYield: batch.portions.yield });
  const planSave = useSave<Batch | undefined>();
  const cookedSave = useSave<Batch>();
  const pending = planSave.isPending || cookedSave.isPending;
  const shortage = batchWarning(batch);

  useLayoutEffect(() => {
    if (!selected || !card.current) return;
    card.current.open = true;
    card.current.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  /** Shows the saved batch. The other form of the card keeps its input, on top of the version that was just saved. */
  function finish(saved: Batch, form: Draft<PlanForm> | Draft<CookedForm>, other: Draft<PlanForm> | Draft<CookedForm>) {
    form.reset();
    hold(other.edited && saved.snapshot === null ? saved : undefined);
    navigate(cookingRoute(saved.cookDate, saved.id));
  }

  async function reload() {
    await client.invalidateQueries();
    plan.reset();
    cooked.reset();
    planSave.reset();
    cookedSave.reset();
    hold();
    navigate(cookingRoute(batch.cookDate, batch.id));
  }

  function savePlan() {
    const { cookDate, fixed, portions } = plan.value;
    planSave.mutate({ path: `/batches/${batch.id}`, method: 'PUT', body: { cookDate, fixedYield: fixed ? portions : null, version: batch.version } },
      { onSuccess: (saved) => { if (saved) finish(saved, plan, cooked); } });
  }

  function removeBatch() {
    // Keep the card until the address no longer selects it.
    hold(batch);
    planSave.mutate({ path: `/batches/${batch.id}?version=${batch.version}`, method: 'DELETE' }, {
      onSuccess: () => {
        navigate(cookingRoute(batch.cookDate));
        hold();
        document.getElementById(headingId)?.focus();
      },
      onError: () => { if (!plan.edited && !cooked.edited) hold(); },
    });
  }

  function saveCooked() {
    cookedSave.mutate({ path: `/batches/${batch.id}/cook`, method: 'POST', body: { ...cooked.value, version: batch.version } },
      { onSuccess: (saved) => finish(saved, cooked, plan) });
  }

  return (
    <details ref={card} className="batch-card group/card rounded-lg border border-line bg-panel">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2 hover:bg-raised [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 text-muted transition-transform group-open/card:rotate-90" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 font-semibold wrap-anywhere sm:flex-1">{batch.name} · {dayLabel(batch.cookDate)} · {portionLabel(batch.portions.yield)}</span>
          <span className="flex flex-wrap gap-1.5">
            <Status tone={batch.cookedYield === null ? 'neutral' : 'good'}>{batch.cookedYield === null ? 'Planned' : 'Cooked'}</Status>
            {shortage && <Status tone="warn">{shortage}</Status>}
            {batch.meals.some((meal) => meal.beforeCookDate) && <Status tone="warn">Meal before cooking</Status>}
          </span>
        </span>
      </summary>
      <div className="grid gap-4 border-t border-line p-4">
        <p className="text-muted">
          {batch.cookedYield === null ? 'Planned' : 'Cooked'} yield: {portionLabel(batch.portions.yield)} · {batch.portions.allocated} allocated · {batch.portions.unassigned} unassigned
        </p>
        <LinkedMeals batch={batch} />
        {batch.snapshot ? <RecipeAtCooking batch={batch} snapshot={batch.snapshot} /> : (
          <>
            <PlanFields
              draft={plan} save={planSave} pending={pending} hold={() => hold(batch)} onSave={savePlan} onReload={() => void reload()}
              onRemove={batch.meals.length ? undefined : removeBatch}
            />
            {batch.portions.yield > 0 && (
              <CookedFields draft={cooked} save={cookedSave} pending={pending} today={today} hold={() => hold(batch)} onSave={saveCooked} onReload={() => void reload()} />
            )}
          </>
        )}
      </div>
    </details>
  );
}

function LinkedMeals({ batch }: { batch: Batch }) {
  return (
    <div>
      <h3 className="font-semibold">Linked meals</h3>
      {batch.meals.length === 0 ? <p className="text-muted">No linked meals</p> : (
        <ul className="mt-1 divide-y divide-line">
          {batch.meals.map((meal) => (
            <li key={meal.id} className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 py-1 fine:min-h-9">
              <a className="text-link inline-flex min-h-11 items-center fine:min-h-0" href={`#${weekRoute(meal.date)}`}>{dayLabel(meal.date)} {meal.slot === 'LUNCH' ? 'lunch' : 'dinner'}</a>
              <span className="text-muted">{portionLabel(meal.portions)}</span>
              {meal.beforeCookDate && <Status tone="warn">Meal is before the cook date</Status>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RecipeAtCooking({ batch, snapshot }: { batch: Batch; snapshot: NonNullable<Batch['snapshot']> }) {
  return (
    <div>
      <h3 className="font-semibold">Recipe at cooking</h3>
      <p className="text-muted">Recipe yield: {portionLabel(snapshot.basePortions)} · Planned at cooking: {portionLabel(batch.preparedPortions!)}</p>
      <ul className="mt-1 grid list-disc gap-1 pl-5 marker:text-muted">
        {snapshot.ingredients.map((line, index) => <li key={index} className="wrap-anywhere">{formatQuantity(line)} {line.name}</li>)}
      </ul>
    </div>
  );
}

interface BatchFormProps<T extends object> {
  draft: Draft<T>; save: ReturnType<typeof useSave<Batch>> | ReturnType<typeof useSave<Batch | undefined>>;
  pending: boolean; hold(): void; onSave(): void; onReload(): void;
}

function useBatchForm<T extends object>({ draft, save, hold }: BatchFormProps<T>) {
  const [problem, setProblem] = useState('');
  return {
    change(patch: Partial<T>) {
      hold();
      draft.change(() => patch);
    },
    onProblem(found: string) {
      setProblem(found);
      save.reset();
    },
    message: problem || (save.isError ? errorMessage(save.error) : ''),
    outdated: isOutdated(save.error),
  };
}

const formClass = 'grid gap-3 border-t border-line pt-4';

function PlanFields({ onRemove, ...props }: BatchFormProps<PlanForm> & { onRemove?(): void }) {
  const { draft: { value }, pending, onSave, onReload } = props;
  const { change, onProblem, message, outdated } = useBatchForm(props);
  return (
    <Form pending={pending} onSave={onSave} onProblem={onProblem} check={() => value.fixed && !validPortions(value.portions) ? portionsProblem : ''} className={formClass}>
      <div className="grid items-end gap-x-4 gap-y-3 sm:grid-cols-[14rem_auto_14rem] sm:justify-start">
        <DateInput label="Cook date" value={value.cookDate} onChange={(event) => change({ cookDate: event.target.value })} />
        <CheckInput label="Set fixed yield" checked={value.fixed} onChange={(fixed) => change({ fixed })} />
        {value.fixed && <PortionsInput label="Fixed yield" value={value.portions} onChange={(portions) => change({ portions })} />}
      </div>
      <Message role="alert">{message}</Message>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" look="primary" disabled={pending}>Save batch</Button>
        {onRemove && (
          <ConfirmButton action="Remove batch" question="Remove this planned batch?" disabled={pending} onConfirm={onRemove}>
            <Trash2 aria-hidden="true" />Remove batch
          </ConfirmButton>
        )}
        {outdated && <Button disabled={pending} onClick={onReload}>Reload batch</Button>}
      </div>
    </Form>
  );
}

function CookedFields({ today, ...props }: BatchFormProps<CookedForm> & { today: string }) {
  const { draft: { value }, pending, onSave, onReload } = props;
  const { change, onProblem, message, outdated } = useBatchForm(props);
  return (
    <details className="group/cooked border-t border-line pt-2">
      <summary className="-mx-2 flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-2 font-medium text-accent hover:bg-raised fine:min-h-9 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 transition-transform group-open/cooked:rotate-90" />Mark cooked
      </summary>
      <Form pending={pending} onSave={onSave} onProblem={onProblem} check={() => validPortions(value.cookedYield) ? '' : portionsProblem} className="grid gap-3 pt-3">
        <div className="grid items-end gap-x-4 gap-y-3 sm:grid-cols-[14rem_14rem]">
          <DateInput label="Actual cook date" max={today} value={value.cookDate} onChange={(event) => change({ cookDate: event.target.value })} />
          <PortionsInput label="Cooked yield" value={value.cookedYield} onChange={(cookedYield) => change({ cookedYield })} />
        </div>
        <Message role="alert">{message}</Message>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={pending}>Save cooked batch</Button>
          {outdated && <Button disabled={pending} onClick={onReload}>Reload batch</Button>}
        </div>
      </Form>
    </details>
  );
}
