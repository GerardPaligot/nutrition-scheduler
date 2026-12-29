import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChefHat, ChevronRight, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { ConfirmButton } from '../components/ConfirmButton';
import { CheckInput, DateInput, Form, PortionsInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, LinkButton, Message, Status } from '../components/ui';
import { WeekHeading } from '../components/WeekHeading';
import { queries, useSave } from '../data';
import { navigate, redirect } from '../route';
import { errorMessage, isOutdated } from '../scripts/api';
import { batchWarning, cookingRoute, isFinished, markCookedRoute, portionLabel, type Batch, type CookingWeek } from '../scripts/batch-model';
import { dayLabel, mondayOf, portionsProblem, validPortions, weekRoute } from '../scripts/planner-model';
import { formatQuantity } from '../scripts/recipe-model';

const headingId = 'cooking-heading';

interface PlanForm { cookDate: string; fixed: boolean; portions: number | null }
interface CookedForm { cookDate: string; cookedYield: number | null }

/**
 * Unsaved input of a batch. The batch stays as it was when the input started, even if another device changes, cooks, or
 * moves it, so that saving still reports the conflict. `week` is the week that shows the input.
 */
interface BatchEdit { week: string; batch: Batch; plan?: PlanForm; cooked?: CookedForm }
type ChangeEdit = (batch: Batch, update: (edit: BatchEdit) => BatchEdit | undefined) => void;

export function Cooking({ week: date, batch: selected, markCooked = false }: { week?: string; batch?: string; markCooked?: boolean }) {
  const week = useQuery(queries.cooking(date));
  // Kept above the week, because saving one form of a batch can move the batch, and the input of its other form, to another week.
  const [edits, setEdits] = useState<Record<number, BatchEdit>>({});
  const start = week.data?.weekStart ?? (date && mondayOf(date));

  const changeEdit = (shown: string): ChangeEdit => (batch, update) => setEdits(({ [batch.id]: current, ...others }) => {
    const next = update(current ?? { week: shown, batch });
    return next ? { ...others, [batch.id]: next } : others;
  });

  return (
    <section aria-labelledby={headingId} className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <WeekHeading id={headingId} title="Cooking schedule" navigation="Cooking week navigation" start={start} route={cookingRoute} home="cooking" />
      <Loaded query={week}>{(data) => (
        <BatchList week={data} edits={edits} changeEdit={changeEdit(data.weekStart)} selected={selected} markCooked={markCooked} settled={!week.isFetching && !week.isError} />
      )}</Loaded>
    </section>
  );
}

function BatchList({ week, edits, changeEdit, selected, markCooked, settled }:
  { week: CookingWeek; edits: Record<number, BatchEdit>; changeEdit: ChangeEdit; selected?: string; markCooked: boolean; settled: boolean }) {
  const present = new Set(week.batches.map((batch) => batch.id));
  const batches = [
    ...week.batches.filter((batch) => edits[batch.id] || String(batch.id) === selected || !isFinished(batch, week.today))
      .map((batch) => edits[batch.id]?.batch ?? batch),
    ...Object.values(edits).filter((edit) => edit.week === week.weekStart && !present.has(edit.batch.id)).map((edit) => edit.batch),
  ];
  const elsewhere = selected !== undefined && settled && !batches.some((batch) => String(batch.id) === selected);
  return (
    <>
      {elsewhere && <MovedBatch key={selected} id={selected} markCooked={markCooked} />}
      {batches.length === 0 && (
        <div className="rounded-lg border border-line bg-panel">
          <Empty>{week.batches.length > 0 ? 'All batches of this week are cooked, and their meals are past.' : 'No batches scheduled for this week.'} <a className="text-link" href="#planner">Plan a batch from a meal</a>.</Empty>
        </div>
      )}
      <div className="grid gap-3">
        {batches.map((batch) => (
          <BatchCard
            key={batch.id} batch={batch} edit={edits[batch.id]} changeEdit={(update) => changeEdit(batch, update)}
            selected={String(batch.id) === selected} markCooked={markCooked} week={week.weekStart} today={week.today}
          />
        ))}
      </div>
    </>
  );
}

/** A link keeps the cook date it was made with. Find the week that the batch is in now. */
function MovedBatch({ id, markCooked }: { id: string; markCooked: boolean }) {
  const batch = useQuery(queries.batch(id));
  const route = batch.data && (markCooked ? markCookedRoute : cookingRoute)(batch.data.cookDate, batch.data.id);
  useEffect(() => {
    if (route) redirect(route);
  }, [route]);
  return <Loaded query={batch}>{() => null}</Loaded>;
}

function BatchCard({ batch, edit, changeEdit, selected, markCooked, week, today }: {
  batch: Batch; edit?: BatchEdit; changeEdit(update: (edit: BatchEdit) => BatchEdit | undefined): void;
  selected: boolean; markCooked: boolean; week: string; today: string;
}) {
  const client = useQueryClient();
  const card = useRef<HTMLDetailsElement>(null);
  const cookedForm = useRef<HTMLDetailsElement>(null);
  const savedPlan: PlanForm = {
    cookDate: batch.cookDate, fixed: batch.fixedYield !== null, portions: batch.fixedYield ?? Math.max(1, batch.portions.yield),
  };
  const savedCooked: CookedForm = { cookDate: batch.cookDate <= today ? batch.cookDate : today, cookedYield: batch.portions.yield };
  const plan = edit?.plan ?? savedPlan;
  const cooked = edit?.cooked ?? savedCooked;
  const planSave = useSave<Batch | undefined>('batch');
  const cookedSave = useSave<Batch>('batch');
  const pending = planSave.isPending || cookedSave.isPending;
  const shortage = batchWarning(batch);

  useLayoutEffect(() => {
    if (!selected || !card.current) return;
    card.current.open = true;
    if (markCooked && cookedForm.current) {
      cookedForm.current.open = true;
      cookedForm.current.querySelector('summary')!.focus({ preventScroll: true });
    }
    (markCooked && cookedForm.current || card.current).scrollIntoView({ block: 'nearest' });
  }, [selected, markCooked]);

  /** Keeps the card on screen while a request can remove the batch from the week. */
  function holdCard() {
    changeEdit((current) => current);
  }

  function releaseCard() {
    changeEdit((current) => current.plan || current.cooked ? current : undefined);
  }

  // A request does not report back to a card that has left the screen.
  useEffect(() => releaseCard, []);

  /** Closes the card of a batch that no longer exists. */
  function close() {
    navigate(cookingRoute(batch.cookDate));
    changeEdit(() => undefined);
    document.getElementById(headingId)?.focus();
  }

  /** Shows the saved batch. The other form of the card keeps its input, on top of the version that was just saved. */
  function finish(saved: Batch, form: 'plan' | 'cooked') {
    const savedWeek = mondayOf(saved.cookDate) ?? week;
    changeEdit((current) => {
      const rest = { ...current, week: savedWeek, batch: saved, [form]: undefined };
      return saved.snapshot === null && (rest.plan || rest.cooked) ? rest : undefined;
    });
    // The week on screen is already up to date.
    if (savedWeek !== week) navigate(cookingRoute(saved.cookDate, saved.id));
    else if (!selected && isFinished(saved, today)) document.getElementById(headingId)?.focus();
  }

  async function reload() {
    await client.invalidateQueries();
    planSave.reset();
    cookedSave.reset();
    changeEdit(() => undefined);
    navigate(cookingRoute(batch.cookDate, batch.id));
  }

  function savePlan() {
    const { cookDate, fixed, portions } = plan;
    planSave.mutate({ path: `/batches/${batch.id}`, method: 'PUT', body: { cookDate, fixedYield: fixed ? portions : null, version: batch.version } },
      { onSuccess: (saved) => saved ? finish(saved, 'plan') : close() });
  }

  function removeBatch() {
    holdCard();
    planSave.mutate({ path: `/batches/${batch.id}?version=${batch.version}`, method: 'DELETE' }, { onSuccess: close, onError: releaseCard });
  }

  function saveCooked() {
    holdCard();
    cookedSave.mutate({ path: `/batches/${batch.id}/cook`, method: 'POST', body: { ...cooked, version: batch.version } },
      { onSuccess: (saved) => finish(saved, 'cooked'), onError: releaseCard });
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
        {batch.snapshot === null && batch.portions.yield > 0 && (
          <LinkButton look="primary" href={`#cook/${batch.id}`} className="justify-self-start"><ChefHat aria-hidden="true" />Start cooking</LinkButton>
        )}
        <LinkedMeals batch={batch} />
        {batch.snapshot ? <RecipeAtCooking batch={batch} snapshot={batch.snapshot} /> : (
          <>
            <PlanFields
              value={plan} save={planSave} pending={pending} onSave={savePlan} onReload={() => void reload()}
              onChange={(patch) => changeEdit((current) => ({ ...current, plan: { ...(current.plan ?? savedPlan), ...patch } }))}
              onRemove={batch.meals.length ? undefined : removeBatch}
            />
            {batch.portions.yield > 0 && (
              <CookedFields
                ref={cookedForm} value={cooked} startsOpen={edit?.cooked !== undefined} save={cookedSave} pending={pending} today={today} onSave={saveCooked} onReload={() => void reload()}
                onChange={(patch) => changeEdit((current) => ({ ...current, cooked: { ...(current.cooked ?? savedCooked), ...patch } }))}
              />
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
  value: T; onChange(patch: Partial<T>): void; save: ReturnType<typeof useSave<Batch>> | ReturnType<typeof useSave<Batch | undefined>>;
  pending: boolean; onSave(): void; onReload(): void;
}

function useBatchForm<T extends object>({ save }: BatchFormProps<T>) {
  const [problem, setProblem] = useState('');
  return {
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
  const { value, onChange: change, pending, onSave, onReload } = props;
  const { onProblem, message, outdated } = useBatchForm(props);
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

function CookedFields({ ref, today, startsOpen, ...props }:
  BatchFormProps<CookedForm> & { ref: Ref<HTMLDetailsElement>; today: string; startsOpen: boolean }) {
  const [open] = useState(startsOpen);
  const { value, onChange: change, pending, onSave, onReload } = props;
  const { onProblem, message, outdated } = useBatchForm(props);
  return (
    <details ref={ref} open={open} className="group/cooked border-t border-line pt-2">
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
