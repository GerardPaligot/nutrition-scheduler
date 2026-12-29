import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ConfirmButton } from '../components/ConfirmButton';
import { CheckInput, Choice, DateInput, Form, PortionsInput, SearchChoice } from '../components/fields';
import { Popup } from '../components/Popup';
import { Button, Fault, Loading, Message } from '../components/ui';
import { queries, useSave } from '../data';
import { errorMessage, isOutdated, type HouseholdMember } from '../scripts/api';
import { batchChoices, matchingBatch, type Batch } from '../scripts/batch-model';
import {
  automaticBatch, automaticPortions, chosenRecipe, dayLabel, editedPortions, groupDinerIds, mealProblem, mealSlots, newBatch, noBatch,
  shownPortions, toMealRequest,
  type DinerGroup, type MealAssignment, type MealForm, type MealSlot, type PlannedWeek,
} from '../scripts/planner-model';
import type { RecipeUse } from '../scripts/history-model';
import { recipeOptions, type RecipeSummary } from '../scripts/recipe-model';
import { useDraft } from '../useDraft';
import { RecipeHistoryButton } from './RecipeHistoryDialog';

/** `opening` counts the times the dialog opened, so that each one starts with a new form. */
export interface OpenedMeal { opening: number; date: string; slot: MealSlot; meal?: MealAssignment }

export const addMealId = (date: string, slot: MealSlot) => `add-meal-${date}-${slot}`;
export const editMealId = (id: number) => `edit-meal-${id}`;

const slots = mealSlots.map(([value, label]) => ({ value, label }));
const dinerGroups: [DinerGroup, string][] = [['everyone', 'Everyone'], ['parents', 'Parents'], ['kids', 'Kids']];

/** Focus in a text field raises the on-screen keyboard over the dialog. */
const isTouchScreen = () => matchMedia('(pointer: coarse)').matches;

export function MealDialog({ open, opened, week, onClose, onSaved }: {
  open: boolean; opened: OpenedMeal; week: PlannedWeek; onClose(): void; onSaved(date?: string): void;
}) {
  const { date, slot } = opened;
  // Follow a refresh of the week. A meal that another device removed keeps its last known version, and saving reports it.
  const planned = week.meals.find((meal) => meal.id === opened.meal?.id);
  const meal = planned ?? opened.meal;
  const save = useSave<MealAssignment | undefined>('meal');
  const start = useRef<HTMLElement>(null);

  function close() {
    save.reset();
    onClose();
  }

  /** The control that opened the dialog, unless the meal has left this slot. */
  function focusAfterClose() {
    const inPlace = planned && planned.date === date && planned.slot === slot;
    return document.getElementById(inPlace ? editMealId(planned.id) : addMealId(date, slot));
  }

  return (
    <Popup
      open={open} title={opened.meal ? 'Edit meal' : 'Add meal'} pending={save.isPending} onClose={close}
      initialFocus={() => (isTouchScreen() ? null : start.current) ?? true} finalFocus={focusAfterClose}
    >
      <MealEditor
        key={opened.opening} {...{ date, slot, meal, save, start }} onCancel={close}
        onDone={(saved) => { onSaved(saved?.date); onClose(); }}
      />
    </Popup>
  );
}

interface EditorProps {
  date: string; slot: MealSlot; meal?: MealAssignment;
  save: ReturnType<typeof useSave<MealAssignment | undefined>>;
  start: RefObject<HTMLElement | null>;
  onCancel(): void; onDone(saved?: MealAssignment): void;
}

/** Loads the choices of the form. */
function MealEditor(props: EditorProps) {
  const recipes = useQuery(queries.recipes);
  const members = useQuery(queries.members);
  const batches = useQuery(queries.batches);
  // The list can have a recipe that another device added after `recipes` was loaded.
  const [listed, setListed] = useState<RecipeUse>();
  // The cached batches can be from before the last saved meal, which may have taken the portions that they show.
  const [openedAt] = useState(Date.now);
  const batchesRefreshed = batches.dataUpdatedAt >= openedAt;
  if (recipes.data && members.data && batches.data) {
    const known = !listed || recipes.data.some((recipe) => recipe.id === listed.id);
    const choices = { recipes: known ? recipes.data : [...recipes.data, listed], members: members.data, batches: batches.data };
    const empty = !choices.members.length || (!choices.recipes.length && !batchChoices(choices.batches, 0, props.meal?.batchId).length);
    if (!empty) return <MealFields {...props} {...choices} batchesRefreshed={batchesRefreshed} listed={listed} onListed={setListed} />;
    return (
      <div className="grid gap-4 p-5">
        <Message role="alert">Add at least one diner and a recipe or cooked batch before planning a meal.</Message>
        <div className="flex flex-wrap gap-2">
          {!choices.recipes.length && <RecipeHistoryButton onChoose={setListed} />}
          <Button onClick={props.onCancel}>Cancel</Button>
        </div>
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

function MealFields({ date, slot, meal, save, start, onCancel, onDone, recipes, listed, onListed, members, batches, batchesRefreshed }:
  EditorProps & { recipes: Pick<RecipeSummary, 'id' | 'name'>[]; listed?: RecipeUse; onListed(recipe: RecipeUse): void; members: HouseholdMember[]; batches: Batch[]; batchesRefreshed: boolean }) {
  const client = useQueryClient();
  const savedBatch = batches.find((batch) => batch.id === meal?.batchId);
  const recipeId = meal?.recipeId ?? savedBatch?.recipeId ?? savedBatch?.sourceRecipeId ?? listed?.id;
  const draft = useDraft<MealForm>({
    date: meal?.date ?? date,
    slot: meal?.slot ?? slot,
    recipe: recipeId == null ? null : String(recipeId),
    batch: meal ? String(meal.batchId ?? noBatch) : automaticBatch,
    cookDate: meal?.date ?? date,
    dinerIds: meal?.diners.map((diner) => diner.id) ?? [],
    portions: meal?.portionOverride ?? automaticPortions,
    version: meal?.version,
  });
  const automatic = draft.value.batch === automaticBatch;
  const match = automatic && batchesRefreshed
    ? matchingBatch(batches, { ...draft.value, portions: shownPortions(draft.value) }, meal) : undefined;
  const form = automatic ? { ...draft.value, batch: String(match?.id ?? noBatch) } : draft.value;
  const change = (patch: Partial<MealForm>) => draft.change(() => patch);
  const [problem, setProblem] = useState('');
  const message = problem || (save.isError ? errorMessage(save.error) : '');
  const pending = save.isPending;

  // The parent can still change the recipe after an automatic selection.
  const batchSetsRecipe = !match && batches.some((batch) => String(batch.id) === form.batch && batch.cookedYield !== null);
  const batchOptions = [
    { value: noBatch, label: 'No batch' },
    { value: newBatch, label: 'Plan a new batch' },
    ...batchChoices(batches, Number(form.recipe), meal?.batchId).map((batch) => ({
      value: String(batch.id),
      label: `${batch.cookedYield === null ? '' : 'Cooked · '}${batch.name} · ${dayLabel(batch.cookDate)} · #${batch.id}`,
    })),
  ];

  const startsAt = useCallback((control: HTMLElement | null) => { start.current = control; }, [start]);

  // The choices can arrive after the dialog opened. The first useful control then takes the focus.
  useEffect(() => { if (!isTouchScreen()) start.current?.focus(); }, [start]);

  const chooseRecipe = (recipe: string) => draft.change((current) => chosenRecipe(current, recipe));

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
      pending={pending} check={() => mealProblem(form, batchSetsRecipe)} onProblem={(found) => { setProblem(found); save.reset(); }}
      onSave={() => write(meal ? 'PUT' : 'POST')} className="flex min-h-0 flex-col"
    >
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5">
        <div className="grid gap-3 min-[26rem]:grid-cols-2">
          <DateInput label="Meal date" name="date" value={form.date} onChange={(event) => change({ date: event.target.value })} />
          <Choice label="Meal slot" options={slots} value={form.slot} onChange={(next) => change({ slot: next as MealSlot })} />
        </div>
        {!batchSetsRecipe && (
          <div className="grid min-w-0 gap-2">
            <SearchChoice
              label="Recipe" placeholder="Choose a recipe" emptyText="No recipe matches your search." inputRef={startsAt}
              options={recipeOptions(recipes)} value={form.recipe} onChange={chooseRecipe}
            />
            <RecipeHistoryButton disabled={pending} onChoose={(recipe) => { onListed(recipe); chooseRecipe(String(recipe.id)); }} />
          </div>
        )}
        <div className="grid min-w-0 gap-1.5">
          <Choice
            label="Cooking batch" triggerRef={batchSetsRecipe ? startsAt : undefined} options={batchOptions}
            value={form.batch} onChange={(batch) => change({ batch })}
          />
          {/* While the batch is automatic, the line stays when it is empty, so that the fields below do not move under the pointer. */}
          <p role="status" className={automatic ? 'min-h-5 text-sm text-muted' : 'sr-only'}>{match && 'This batch was selected automatically.'}</p>
        </div>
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
        <PortionsInput
          label="Portions" value={shownPortions(form)}
          onChange={(count) => draft.change(({ dinerIds }) => ({ portions: editedPortions(dinerIds, count) }))}
        />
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
