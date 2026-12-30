import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpDown, Pencil, Plus, RefreshCw } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { CheckInput, Choice, DateInput, Form, TextInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, LinkButton, Message, Panel, Status } from '../components/ui';
import { queries, useSave } from '../data';
import { navigate } from '../route';
import { errorMessage, isOutdated } from '../scripts/api';
import { cookingRoute, portionLabel } from '../scripts/batch-model';
import { dayLabel, mealSlots, weekRoute } from '../scripts/planner-model';
import { decimalText, formatQuantity, type IngredientUnit } from '../scripts/recipe-model';
import {
  atHomeForm, isIngredient, itemLabel, lineLabel, sectionGroups, shoppingRangeProblem, shoppingRoute, unitOptions, withSaved,
  type AddedItem, type AtHomeForm, type ListEntry, type ShoppingLine, type ShoppingList, type ShoppingRange,
} from '../scripts/shopping-model';
import { useDraft, type Draft } from '../useDraft';
import { addItemId, editItemId, ItemDialog, type OpenedItem } from './ItemDialog';
import { OrderDialog, orderButtonId } from './OrderDialog';
import { sectionButtonId, SectionDialog, type OpenedSection } from './SectionDialog';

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

/** The open forms for quantities at home, by row. A form without input is null and follows the server. */
type AtHomeForms = Record<string, AtHomeForm | null | undefined>;

const noForms: AtHomeForms = {};
const lineKey = ({ ingredientId, family }: ShoppingLine) => `${ingredientId}-${family}`;

function Results({ list }: { list: ShoppingList }) {
  // The dialogs and the input of the rows are here, because a new section moves a row to another group and mounts it again.
  const forms = useDraft(noForms);
  const [item, setItem] = useState<OpenedItem & { open: boolean }>();
  const [section, setSection] = useState<OpenedSection & { open: boolean }>();
  const [ordering, setOrdering] = useState(false);
  const editItem = (edited?: AddedItem) => setItem((previous) => ({ open: true, opening: (previous?.opening ?? 0) + 1, item: edited }));
  const editSection = (line: ShoppingLine) => setSection((previous) => ({ open: true, opening: (previous?.opening ?? 0) + 1, line }));
  const groups = sectionGroups(list);
  const notes = list.batches.length > 0 || list.unbatchedMeals.length > 0;
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] items-start gap-4 ${notes ? 'lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''}`}>
      <Panel
        title="Items to buy"
        actions={(
          <div className="flex flex-wrap gap-2">
            {groups.length > 0 && <Button id={orderButtonId} onClick={() => setOrdering(true)}><ArrowUpDown aria-hidden="true" />Order</Button>}
            <Button id={addItemId} onClick={() => editItem()}><Plus aria-hidden="true" />Add item</Button>
          </div>
        )}
      >
        {groups.length === 0 && <Empty>No ingredients required for this date range.</Empty>}
        {groups.map(({ group, entries }) => (
          <SectionGroup key={group} title={group}>
            {entries.map((entry) => isIngredient(entry)
              ? <IngredientItem key={lineKey(entry)} line={entry} list={list} forms={forms} onEditSection={() => editSection(entry)} />
              : <ExtraItem key={entry.id} item={entry} list={list} onEdit={() => editItem(entry)} />)}
          </SectionGroup>
        ))}
      </Panel>
      <OrderDialog open={ordering} list={list} onClose={() => setOrdering(false)} />
      {item && <ItemDialog open={item.open} opened={item} list={list} onClose={() => setItem({ ...item, open: false })} />}
      {section && <SectionDialog open={section.open} opened={section} list={list} onClose={() => setSection({ ...section, open: false })} />}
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

function SectionGroup({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="not-last:border-b not-last:border-line">
      <h3 id={heading} className="border-b border-line bg-raised px-4 py-2 text-sm font-semibold">{title}</h3>
      <ul className="@container divide-y divide-line">{children}</ul>
    </section>
  );
}

/** Saves a change to one entry of the list, and shows the answer at once, so that quick ticks do not wait for each other. */
function useEntrySave<Entry extends ListEntry>(range: ShoppingRange) {
  return useSave<Entry>('shopping', (saved, client) => client.setQueriesData<ShoppingList>(
    { queryKey: ['shopping'] }, (list) => list && withSaved(list, range, saved),
  ));
}

function TickBox({ entry, name, saving, onChange }: { entry: ListEntry; name: string; saving: boolean; onChange(ticked: boolean): void }) {
  return (
    <div className="relative">
      <div className={`font-medium ${entry.ticked ? 'line-through' : ''}`}>
        <CheckInput label={entry.name} name={name} checked={entry.ticked} onChange={onChange} />
      </div>
      {/* Over the row, so that nothing moves while the parent ticks the next item. */}
      {saving && <p role="status" className="appear-late pointer-events-none absolute top-1/2 right-0 -translate-y-1/2 bg-panel pl-2 text-sm text-muted">Saving…</p>}
    </div>
  );
}

function ExtraItem({ item, list, onEdit }: { item: AddedItem; list: ShoppingList; onEdit(): void }) {
  const client = useQueryClient();
  const save = useEntrySave<AddedItem>(list);
  const label = itemLabel(item);

  function tick(ticked: boolean) {
    if (!save.isPending) save.mutate({ path: `/shopping/items/${item.id}/tick`, method: 'PUT', body: { ticked } });
  }

  async function reload() {
    await client.invalidateQueries({ queryKey: ['shopping'] });
    save.reset();
    // Only a removed item needs this, so its row goes away.
    document.getElementById(addItemId)?.focus();
  }

  return (
    <li className={`grid gap-3 px-4 py-3 ${item.ticked ? 'text-muted' : ''}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 @lg:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="col-span-2 @lg:col-span-1"><TickBox entry={item} name={label} saving={save.isPending} onChange={tick} /></div>
        <p className="text-lg/6 font-semibold tabular-nums">{item.amount && formatQuantity(item.amount)}</p>
        <Button id={editItemId(item.id)} aria-label={`Edit ${label}`} disabled={save.isPending} onClick={onEdit}><Pencil aria-hidden="true" />Edit</Button>
      </div>
      <Message role="alert">{save.isError && errorMessage(save.error)}</Message>
      {isOutdated(save.error) && <Button className="justify-self-start" onClick={() => void reload()}>Reload list</Button>}
    </li>
  );
}

function IngredientItem({ line, list, forms, onEditSection }: {
  line: ShoppingLine; list: ShoppingList; forms: Draft<AtHomeForms>; onEditSection(): void;
}) {
  const client = useQueryClient();
  const editButton = useRef<HTMLButtonElement>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  const key = lineKey(line);
  const input = forms.value[key];
  const open = input !== undefined;
  const form = input ?? atHomeForm(line);
  const setInput = (next: AtHomeForm | null | undefined) => forms.change(() => ({ [key]: next }));
  const save = useEntrySave<ShoppingLine>(list);
  const { start, end } = list;
  const { ingredientId, family } = line;
  const label = lineLabel(line);

  /** Not with `autoFocus`, which would take the focus again when the row moves. */
  function openForm() {
    flushSync(() => setInput(null));
    quantityInput.current?.focus();
  }

  function close() {
    setInput(undefined);
    save.reset();
  }

  function closeForm() {
    close();
    editButton.current?.focus();
  }

  function saveAtHome(quantity: string | null) {
    const { unit, version } = form;
    const atHome = quantity === null ? null : { quantity: decimalText(quantity), unit };
    save.mutate({ path: '/shopping/at-home', method: 'PUT', body: { start, end, ingredientId, family, version, atHome } }, { onSuccess: closeForm });
  }

  function haveEnough() {
    const { required, version } = line;
    save.mutate({ path: '/shopping/have-enough', method: 'POST', body: { start, end, ingredientId, family, version, required } }, { onSuccess: close });
  }

  function tick(ticked: boolean) {
    if (!save.isPending) save.mutate({ path: '/shopping/tick', method: 'PUT', body: { start, end, ingredientId, family, ticked, toBuy: line.toBuy } });
  }

  async function reload() {
    await client.invalidateQueries({ queryKey: ['shopping'] });
    if (open) setInput(null);
    save.reset();
    editButton.current?.focus();
  }

  return (
    <li className={`grid gap-3 px-4 py-3 ${line.ticked ? 'text-muted' : ''}`}>
      <div className="grid items-center gap-x-4 gap-y-2 @lg:grid-cols-[minmax(0,1fr)_auto] @[52rem]:grid-cols-[minmax(0,1fr)_17rem_auto]">
        <TickBox entry={line} name={label} saving={save.isPending} onChange={tick} />
        <dl className="grid grid-cols-[4fr_4fr_5fr] items-baseline gap-x-2 tabular-nums @lg:col-span-2 @lg:row-start-2 @[52rem]:col-span-1 @[52rem]:col-start-2 @[52rem]:row-start-1">
          <div><dt className="text-xs text-muted">Required</dt><dd className="wrap-anywhere">{formatQuantity(line.required)}</dd></div>
          <div><dt className="text-xs text-muted">At home</dt><dd className="wrap-anywhere">{line.atHome ? formatQuantity(line.atHome) : 'None'}</dd></div>
          <div><dt className="text-xs text-muted">To buy</dt><dd className="text-lg/6 font-semibold wrap-anywhere">{formatQuantity(line.toBuy)}</dd></div>
        </dl>
        <div className="flex flex-wrap gap-2 @lg:col-start-2 @lg:row-start-1 @[52rem]:col-start-3">
          <Button
            ref={editButton} aria-expanded={open} aria-label={`Edit what is at home: ${label}`} disabled={save.isPending}
            onClick={open ? closeForm : openForm}
          >Edit</Button>
          <Button aria-label={`Have enough: ${label}`} disabled={save.isPending || line.toBuy.quantity === '0'} onClick={haveEnough}>Have enough</Button>
          <Button id={sectionButtonId(line)} aria-label={`Section: ${label}`} disabled={save.isPending} onClick={onEditSection}>Section</Button>
        </div>
      </div>
      {open && (
        <Form
          aria-label={`At home: ${label}`} pending={save.isPending} className="grid gap-3"
          onSave={() => input ? saveAtHome(form.quantity) : closeForm()}
        >
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-3 @xl:grid-cols-[12rem_6rem]">
            <TextInput
              ref={quantityInput} label="Quantity at home" inputMode="decimal" autoComplete="off" value={form.quantity}
              onChange={(event) => setInput({ ...form, quantity: event.target.value })}
            />
            {family !== 'COUNT' && (
              <Choice label="Unit" options={unitOptions(family)} value={form.unit} onChange={(unit) => setInput({ ...form, unit: unit as IngredientUnit })} />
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
