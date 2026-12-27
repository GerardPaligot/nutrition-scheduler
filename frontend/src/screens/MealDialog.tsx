import { Dialog } from '@base-ui/react/dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { backdropClass, ConfirmButton } from '../components/ConfirmButton';
import { CheckInput, Choice, DateInput, Form, PortionsInput } from '../components/fields';
import { Button, Fault, Loading, Message } from '../components/ui';
import { queries, useSave } from '../data';
import { errorMessage, isOutdated, type HouseholdMember } from '../scripts/api';
import { batchChoices, type Batch } from '../scripts/batch-model';
import {
  dayLabel, groupDinerIds, mealProblem, mealSlots, newBatch, noBatch, plannedPortions, toMealRequest,
  type DinerGroup, type MealAssignment, type MealForm, type MealSlot, type PlannedWeek,
} from '../scripts/planner-model';
import type { RecipeSummary } from '../scripts/recipe-model';
import { useDraft } from '../useDraft';

/** `opening` counts the times the dialog opened, so that each one starts with a new form. */
export interface OpenedMeal { opening: number; date: string; slot: MealSlot; meal?: MealAssignment }

export const addMealId = (date: string, slot: MealSlot) => `add-meal-${date}-${slot}`;
export const editMealId = (id: number) => `edit-meal-${id}`;

const slots = mealSlots.map(([value, label]) => ({ value, label }));
const dinerGroups: [DinerGroup, string][] = [['everyone', 'Everyone'], ['parents', 'Parents'], ['kids', 'Kids']];

export function MealDialog({ open, opened, week, onClose, onSaved }: {
  open: boolean; opened: OpenedMeal; week: PlannedWeek; onClose(): void; onSaved(date?: string): void;
}) {
  const { date, slot } = opened;
  // Follow a refresh of the week. A meal that another device removed keeps its last known version, and saving reports it.
  const planned = week.meals.find((meal) => meal.id === opened.meal?.id);
  const meal = planned ?? opened.meal;
  const save = useSave<MealAssignment | undefined>('meal');
  const pending = save.isPending;
  const start = useRef<HTMLButtonElement>(null);

  function close() {
    if (pending) return;
    save.reset();
    onClose();
  }

  /** The control that opened the dialog, unless the meal has left this slot. */
  function focusAfterClose() {
    const inPlace = planned && planned.date === date && planned.slot === slot;
    return document.getElementById(inPlace ? editMealId(planned.id) : addMealId(date, slot));
  }

  return (
    <Dialog.Root open={open} disablePointerDismissal onOpenChange={(next) => { if (!next) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className={backdropClass} />
        <Dialog.Popup
          initialFocus={() => start.current ?? true} finalFocus={focusAfterClose}
          className="fixed top-1/2 left-1/2 z-40 flex max-h-[calc(100dvh-1.5rem)] w-[min(100%-1.5rem,36rem)] -translate-1/2 flex-col rounded-xl border border-line bg-panel shadow-xl transition-opacity duration-150 outline-none data-ending-style:opacity-0 data-starting-style:opacity-0"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line py-1.5 pr-2 pl-5">
            <Dialog.Title className="text-base font-semibold">{opened.meal ? 'Edit meal' : 'Add meal'}</Dialog.Title>
            <Dialog.Close
              disabled={pending} aria-label="Close"
              className="inline-flex size-11 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink fine:size-9"
            ><X aria-hidden="true" className="size-5" /></Dialog.Close>
          </div>
          <MealEditor
            key={opened.opening} {...{ date, slot, meal, save, start }} onCancel={close}
            onDone={(saved) => { onSaved(saved?.date); onClose(); }}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface EditorProps {
  date: string; slot: MealSlot; meal?: MealAssignment;
  save: ReturnType<typeof useSave<MealAssignment | undefined>>;
  start: RefObject<HTMLButtonElement | null>;
  onCancel(): void; onDone(saved?: MealAssignment): void;
}

/** Loads the choices of the form. */
function MealEditor(props: EditorProps) {
  const recipes = useQuery(queries.recipes);
  const members = useQuery(queries.members);
  const batches = useQuery(queries.batches);
  if (recipes.data && members.data && batches.data) {
    const choices = { recipes: recipes.data, members: members.data, batches: batches.data };
    const empty = !choices.members.length || (!choices.recipes.length && !batchChoices(choices.batches, 0, props.meal?.batchId).length);
    if (!empty) return <MealFields {...props} {...choices} />;
    return (
      <div className="grid gap-4 p-5">
        <Message role="alert">Add at least one diner and a recipe or cooked batch before planning a meal.</Message>
        <Button className="justify-self-start" onClick={props.onCancel}>Cancel</Button>
      </div>
    );
  }
  const requests = [recipes, members, batches];
  const failed = requests.filter((request) => request.isError);
  return (
    <div className="grid gap-4 p-5">
      {failed.length > 0
        ? <Fault message={errorMessage(failed[0].error)} onRetry={() => failed.forEach((request) => void request.refetch())} />
        : <Loading />}
      <Button className="justify-self-start" onClick={props.onCancel}>Cancel</Button>
    </div>
  );
}

function MealFields({ date, slot, meal, save, start, onCancel, onDone, recipes, members, batches }:
  EditorProps & { recipes: RecipeSummary[]; members: HouseholdMember[]; batches: Batch[] }) {
  const client = useQueryClient();
  const recipeId = meal?.recipeId ?? batches.find((batch) => batch.id === meal?.batchId)?.recipeId;
  const draft = useDraft<MealForm>({
    date: meal?.date ?? date,
    slot: meal?.slot ?? slot,
    recipe: recipeId == null ? null : String(recipeId),
    batch: meal?.batchId == null ? noBatch : String(meal.batchId),
    cookDate: meal?.date ?? date,
    dinerIds: meal?.diners.map((diner) => diner.id) ?? [],
    customPortions: meal?.portionOverride != null,
    portions: meal?.portionOverride ?? null,
    version: meal?.version,
  });
  const form = draft.value;
  const change = (patch: Partial<MealForm>) => draft.change(() => patch);
  const [problem, setProblem] = useState('');
  const message = problem || (save.isError ? errorMessage(save.error) : '');
  const pending = save.isPending;

  const usesCookedBatch = batches.some((batch) => String(batch.id) === form.batch && batch.cookedYield !== null);
  const batchOptions = (recipe: string | null) => [
    { value: noBatch, label: 'No batch' },
    { value: newBatch, label: 'Plan a new batch' },
    ...batchChoices(batches, Number(recipe), meal?.batchId).map((batch) => ({
      value: String(batch.id),
      label: `${batch.cookedYield === null ? '' : 'Cooked · '}${batch.name} · ${dayLabel(batch.cookDate)} · #${batch.id}`,
    })),
  ];

  // The choices can arrive after the dialog opened. The first useful control then takes the focus.
  useEffect(() => start.current?.focus(), [start]);

  function chooseRecipe(recipe: string) {
    const available = batchOptions(recipe).some((option) => option.value === form.batch);
    change({ recipe, batch: available ? form.batch : noBatch });
  }

  function write(method: 'POST' | 'PUT' | 'DELETE') {
    const item = meal ? `/planner/meals/${meal.id}` : '/planner/meals';
    save.mutate(method === 'DELETE'
      ? { path: `${item}?version=${form.version}`, method }
      : { path: item, method, body: toMealRequest(form) }, { onSuccess: onDone });
  }

  async function reload() {
    await client.invalidateQueries();
    onCancel();
  }

  return (
    <Form
      pending={pending} check={() => mealProblem(form, usesCookedBatch)} onProblem={(found) => { setProblem(found); save.reset(); }}
      onSave={() => write(meal ? 'PUT' : 'POST')} className="flex min-h-0 flex-col"
    >
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5">
        <div className="grid gap-3 min-[26rem]:grid-cols-2">
          <DateInput label="Meal date" name="date" value={form.date} onChange={(event) => change({ date: event.target.value })} />
          <Choice label="Meal slot" options={slots} value={form.slot} onChange={(next) => change({ slot: next as MealSlot })} />
        </div>
        {!usesCookedBatch && (
          <Choice
            label="Recipe" placeholder="Choose a recipe" triggerRef={start} value={form.recipe} onChange={chooseRecipe}
            options={recipes.map((recipe) => ({ value: String(recipe.id), label: recipe.name }))}
          />
        )}
        <Choice
          label="Cooking batch" triggerRef={usesCookedBatch ? start : undefined} options={batchOptions(form.recipe)}
          value={form.batch} onChange={(batch) => change({ batch })}
        />
        {form.batch === newBatch && (
          <DateInput label="Cook date" name="cookDate" value={form.cookDate} onChange={(event) => change({ cookDate: event.target.value })} />
        )}
        <fieldset className="grid min-w-0 gap-2">
          <legend className="field-label mb-1.5">Diners</legend>
          <div className="flex flex-wrap gap-2">
            {dinerGroups.map(([group, label]) => (
              <Button key={group} disabled={pending} onClick={() => change({ dinerIds: groupDinerIds(group, members) })}>{label}</Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-x-4">
            {members.map((member) => (
              <CheckInput
                key={member.id} label={member.name} checked={form.dinerIds.includes(member.id)}
                onChange={(checked) => draft.change(({ dinerIds }) => ({
                  dinerIds: checked ? [...dinerIds, member.id] : dinerIds.filter((id) => id !== member.id),
                }))}
              />
            ))}
          </div>
        </fieldset>
        <div className="grid gap-1">
          <CheckInput
            label="Set portions manually" checked={form.customPortions}
            onChange={(customPortions) => change({ customPortions, portions: customPortions ? plannedPortions(form.dinerIds, null) : null })}
          />
          <PortionsInput
            label="Portions" readOnly={!form.customPortions} onChange={(portions) => change({ portions })}
            value={form.customPortions ? form.portions : plannedPortions(form.dinerIds, null)}
          />
        </div>
      </div>
      <div className="grid gap-3 border-t border-line px-5 py-3">
        <Message role="alert">{message}</Message>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={pending}>Save meal</Button>
          <Button disabled={pending} onClick={onCancel}>Cancel</Button>
          {isOutdated(save.error) && <Button disabled={pending} onClick={() => void reload()}>Reload week</Button>}
          {meal && (
            <div className="ml-auto">
              <ConfirmButton action="Remove meal" question="Remove this meal from the plan?" disabled={pending} onConfirm={() => { setProblem(''); write('DELETE'); }} />
            </div>
          )}
        </div>
      </div>
    </Form>
  );
}
