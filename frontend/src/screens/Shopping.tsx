import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { Choice, DateInput, Form, TextInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, LinkButton, Message, Panel, Status } from '../components/ui';
import { queries, useSave } from '../data';
import { navigate } from '../route';
import { errorMessage, isOutdated } from '../scripts/api';
import { cookingRoute, portionLabel } from '../scripts/batch-model';
import { dayLabel, mealSlots, weekRoute } from '../scripts/planner-model';
import { decimalText, formatQuantity, type IngredientUnit } from '../scripts/recipe-model';
import {
  atHomeForm, lineLabel, shoppingRangeProblem, shoppingRoute, unitOptions, type ShoppingLine, type ShoppingList, type ShoppingRange,
} from '../scripts/shopping-model';
import { useDraft } from '../useDraft';

export function Shopping({ path }: { path: string }) {
  const list = useQuery(queries.shopping(path));
  const [, start = '', end = ''] = path.split('/');
  const range = useDraft<ShoppingRange>(list.data ? { start: list.data.start, end: list.data.end } : { start, end }, path);
  const [problem, setProblem] = useState('');

  function refresh() {
    const next = shoppingRoute(range.value);
    if (next === path) void list.refetch();
    else navigate(next);
  }

  return (
    <section aria-labelledby="shopping-heading" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <h2 id="shopping-heading" className="text-xl font-semibold tracking-tight">Shopping list</h2>
      <Form
        pending={false} check={() => shoppingRangeProblem(range.value)} onProblem={setProblem} onSave={refresh}
        className="grid gap-3 rounded-lg border border-line bg-panel p-4"
      >
        <div className="grid items-end gap-3 min-[26rem]:grid-cols-2 lg:grid-cols-[14rem_14rem_auto] lg:justify-start">
          <DateInput label="Start date" name="start" value={range.value.start} onChange={(event) => range.change(() => ({ start: event.target.value }))} />
          <DateInput label="End date" name="end" value={range.value.end} onChange={(event) => range.change(() => ({ end: event.target.value }))} />
          <div className="flex flex-wrap gap-2 min-[26rem]:col-span-2 lg:col-span-1">
            <Button type="submit" look="primary"><RefreshCw aria-hidden="true" />Refresh list</Button>
            <LinkButton href="#shopping" onClick={() => { range.reset(); setProblem(''); }}>This week</LinkButton>
          </div>
        </div>
        <Message role="alert">{problem}</Message>
      </Form>
      {/* The key drops unsaved input with its list, so that it is never saved in another one. */}
      <Loaded query={list}>{(data) => <Results key={shoppingRoute(data)} list={data} />}</Loaded>
    </section>
  );
}

function Results({ list }: { list: ShoppingList }) {
  const notes = list.batches.length > 0 || list.unbatchedMeals.length > 0;
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] items-start gap-4 ${notes ? 'lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''}`}>
      <Panel title="Ingredients required">
        {list.ingredients.length === 0 ? <Empty>No ingredients required for this date range.</Empty> : (
          <ul className="@container divide-y divide-line">
            {list.ingredients.map((line) => <IngredientItem key={`${line.ingredientId}-${line.family}`} line={line} list={list} />)}
          </ul>
        )}
      </Panel>
      {notes && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          {list.unbatchedMeals.length > 0 && (
            <Panel title="Meals without a cooking batch">
              <p className="border-b border-line px-4 py-3 text-sm text-muted">Plan a cooking batch for these meals to include their ingredients.</p>
              <ul className="divide-y divide-line">
                {list.unbatchedMeals.map((meal, index) => (
                  <LinkedItem
                    key={index} name={meal.recipeName} route={weekRoute(meal.date)}
                    detail={`${dayLabel(meal.date)} · ${mealSlots.find(([slot]) => slot === meal.slot)![1]}`}
                  />
                ))}
              </ul>
            </Panel>
          )}
          {list.batches.length > 0 && (
            <Panel title="Batches to cook">
              <ul className="divide-y divide-line">
                {list.batches.map((batch) => (
                  <LinkedItem
                    key={batch.id} name={batch.name} route={cookingRoute(batch.cookDate, batch.id)}
                    detail={`${dayLabel(batch.cookDate)} · ${portionLabel(batch.plannedPortions)}`}
                    warning={batch.shortage > 0 ? `Short by ${portionLabel(batch.shortage)}` : undefined}
                  />
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}

function IngredientItem({ line, list: { start, end } }: { line: ShoppingLine; list: ShoppingList }) {
  const client = useQueryClient();
  const editButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const draft = useDraft(atHomeForm(line));
  const save = useSave<ShoppingLine>('atHome');
  const { ingredientId, family } = line;
  const label = lineLabel(line);

  function close() {
    draft.reset();
    save.reset();
    setOpen(false);
  }

  function closeForm() {
    close();
    editButton.current?.focus();
  }

  function saveAtHome(quantity: string | null) {
    const { unit, version } = draft.value;
    const atHome = quantity === null ? null : { quantity: decimalText(quantity), unit };
    save.mutate({ path: '/shopping/at-home', method: 'PUT', body: { start, end, ingredientId, family, version, atHome } }, { onSuccess: closeForm });
  }

  function haveEnough() {
    const { required, version } = line;
    save.mutate({ path: '/shopping/have-enough', method: 'POST', body: { start, end, ingredientId, family, version, required } }, { onSuccess: close });
  }

  async function reload() {
    await client.invalidateQueries({ queryKey: ['shopping'] });
    draft.reset();
    save.reset();
    editButton.current?.focus();
  }

  return (
    <li className="grid gap-3 px-4 py-3">
      <div className="grid items-center gap-x-4 gap-y-2 @md:grid-cols-[minmax(0,1fr)_auto] @[40rem]:grid-cols-[minmax(0,1fr)_17rem_auto]">
        <p className="font-medium wrap-anywhere">{line.name}</p>
        <dl className="grid grid-cols-[4fr_4fr_5fr] items-baseline gap-x-2 tabular-nums @md:col-span-2 @md:row-start-2 @[40rem]:col-span-1 @[40rem]:col-start-2 @[40rem]:row-start-1">
          <div><dt className="text-xs text-muted">Required</dt><dd className="wrap-anywhere">{formatQuantity(line.required)}</dd></div>
          <div><dt className="text-xs text-muted">At home</dt><dd className="wrap-anywhere">{line.atHome ? formatQuantity(line.atHome) : 'None'}</dd></div>
          <div><dt className="text-xs text-muted">To buy</dt><dd className="text-lg/6 font-semibold wrap-anywhere">{formatQuantity(line.toBuy)}</dd></div>
        </dl>
        <div className="flex flex-wrap gap-2 @md:col-start-2 @md:row-start-1 @[40rem]:col-start-3">
          <Button
            ref={editButton} aria-expanded={open} aria-label={`Edit what is at home: ${label}`} disabled={save.isPending}
            onClick={open ? closeForm : () => setOpen(true)}
          >Edit</Button>
          <Button aria-label={`Have enough: ${label}`} disabled={save.isPending || line.toBuy.quantity === '0'} onClick={haveEnough}>Have enough</Button>
        </div>
      </div>
      {open && (
        <Form
          aria-label={`At home: ${label}`} pending={save.isPending} className="grid gap-3"
          onSave={() => draft.edited ? saveAtHome(draft.value.quantity) : closeForm()}
        >
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-3 @xl:grid-cols-[12rem_6rem]">
            <TextInput
              label="Quantity at home" inputMode="decimal" autoComplete="off" autoFocus value={draft.value.quantity}
              onChange={(event) => draft.change(() => ({ quantity: event.target.value }))}
            />
            {family !== 'COUNT' && (
              <Choice label="Unit" options={unitOptions(family)} value={draft.value.unit} onChange={(unit) => draft.change(() => ({ unit: unit as IngredientUnit }))} />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" look="primary" disabled={save.isPending}>Save</Button>
            {line.atHome && <Button disabled={save.isPending} onClick={() => saveAtHome(null)}>Clear</Button>}
            <Button disabled={save.isPending} onClick={closeForm}>Cancel</Button>
          </div>
        </Form>
      )}
      <Message role="alert">{save.isError && errorMessage(save.error)}</Message>
      {isOutdated(save.error) && <Button className="justify-self-start" onClick={() => void reload()}>Reload list</Button>}
    </li>
  );
}

function LinkedItem({ name, route, detail, warning }: { name: string; route: string; detail: string; warning?: string }) {
  return (
    <li className="relative flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-raised">
      <span className="min-w-0 flex-1 basis-48">
        <a href={`#${route}`} className="font-medium wrap-anywhere after:absolute after:inset-0">{name}</a>
        <span className="block text-sm text-muted">{detail}</span>
      </span>
      {warning && <Status tone="warn">{warning}</Status>}
    </li>
  );
}
