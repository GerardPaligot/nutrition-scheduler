import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { Choice, Form, PortionsInput, TextArea, TextInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, LinkButton, Message, Panel, Status } from '../components/ui';
import { queries, useSave } from '../data';
import { navigate } from '../route';
import { errorMessage, isOutdated } from '../scripts/api';
import { portionsProblem, validPortions } from '../scripts/planner-model';
import {
  importedLines, ingredientUnits, needsCorrection, toRecipeDraft, type EditableLine, type ImportedRecipe, type IngredientLine, type IngredientUnit, type Recipe,
} from '../scripts/recipe-model';
import { useDraft } from '../useDraft';

const units = ingredientUnits.map(([value, label]) => ({ value, label }));

type IngredientRow = EditableLine & { key: number };
interface StepRow { key: number; text: string }
interface RecipeForm { name: string; basePortions: number | null; ingredients: IngredientRow[]; steps: StepRow[]; version?: number }

// Rows need an identity of their own, because two lines can hold the same text.
let lastKey = 0;
const ingredientRow = (line?: EditableLine): IngredientRow => ({ name: '', quantity: '', unit: 'COUNT', ...line, key: ++lastKey });
const stepRow = (text = ''): StepRow => ({ key: ++lastKey, text });

function recipeForm(recipe?: Recipe, imported?: ImportedRecipe): RecipeForm {
  if (recipe) return { ...recipe, ingredients: recipe.ingredients.map(ingredientRow), steps: recipe.steps.map(stepRow) };
  const lines = imported ? importedLines(imported) : [];
  return {
    name: imported?.name ?? '',
    basePortions: imported?.basePortions ?? null,
    ingredients: lines.length > 0 ? lines.map(ingredientRow) : [ingredientRow()],
    steps: imported?.steps.map(stepRow) ?? [],
  };
}

/** Edits the saved recipe `id`, or adds a recipe that starts empty or from `imported`. */
export function RecipeEditor({ id, imported }: { id?: string; imported?: ImportedRecipe }) {
  return id === undefined ? <Editor imported={imported} /> : <SavedRecipeEditor id={id} />;
}

function SavedRecipeEditor({ id }: { id: string }) {
  const recipe = useQuery(queries.recipe(id));
  return <Loaded query={recipe}>{(data) => <Editor recipe={data} onReload={async () => (await recipe.refetch()).isSuccess} />}</Loaded>;
}

function Editor({ recipe, imported, onReload }: { recipe?: Recipe; imported?: ImportedRecipe; onReload?(): Promise<boolean> }) {
  const draft = useDraft(useMemo(() => recipeForm(recipe, imported), [recipe, imported]));
  const { name, basePortions, ingredients, steps, version } = draft.value;
  const suggestions = useQuery(queries.ingredients);
  const save = useSave<Recipe>('recipe');
  const [problem, setProblem] = useState('');
  const pending = save.isPending;
  const unclear = ingredients.filter(needsCorrection).length;
  const message = problem || (save.isError ? errorMessage(save.error) : '');

  function saveRecipe() {
    const body = toRecipeDraft(name, String(basePortions), ingredients.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
      steps.map((step) => step.text), version);
    save.mutate(recipe ? { path: `/recipes/${recipe.id}`, method: 'PUT', body } : { path: '/recipes', method: 'POST', body },
      { onSuccess: (saved) => navigate(`recipes/${saved.id}`) });
  }

  async function reload() {
    if (!await onReload?.()) return;
    draft.reset();
    save.reset();
  }

  function editIngredient(key: number, patch: Partial<IngredientLine>) {
    draft.change((form) => ({ ingredients: form.ingredients.map((row) => row.key === key ? { ...row, ...patch } : row) }));
  }

  function changeRows(patch: (form: RecipeForm) => Partial<RecipeForm>, focus: string) {
    flushSync(() => draft.change(patch));
    document.getElementById(focus)?.focus();
  }

  /** After a removal, the focus goes to the row that took its place, or to the last one. */
  function neighbor(rows: { key: number }[], index: number, prefix: string, add: string) {
    const next = rows[index + 1] ?? rows[index - 1];
    return next ? `${prefix}-${next.key}` : add;
  }

  return (
    <Panel title={recipe ? 'Edit recipe' : 'Add recipe'}>
      {imported && (
        <div className="grid gap-1 border-b border-line p-4">
          <p>Nothing is saved yet. Check the recipe, then save it.</p>
          {unclear > 0 && <p className="text-warn">{unclear === 1 ? '1 ingredient needs' : `${unclear} ingredients need`} correction.</p>}
        </div>
      )}
      <Form
        pending={pending} onSave={saveRecipe} className="grid gap-6 p-4"
        check={() => validPortions(basePortions) ? '' : portionsProblem} onProblem={(found) => { setProblem(found); save.reset(); }}
      >
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <TextInput
            label="Recipe name" name="name" maxLength={120} required autoFocus value={name}
            onChange={(event) => draft.change(() => ({ name: event.target.value }))}
          />
          <PortionsInput label="Base portions" value={basePortions} onChange={(count) => draft.change(() => ({ basePortions: count }))} />
        </div>

        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-3 font-semibold">Ingredients</legend>
          {ingredients.map((row, index) => (
            <div key={row.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2 border-b border-line pb-3 sm:grid-cols-[minmax(0,2.2fr)_minmax(5rem,0.8fr)_minmax(6rem,0.8fr)_auto] sm:border-0 sm:pb-0">
              {row.source !== undefined && (
                <p id={`source-${row.key}`} className="col-span-full flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
                  <span className="min-w-0 wrap-anywhere">Original text: {row.source}</span>
                  {needsCorrection(row) && <Status tone="warn">Needs correction</Status>}
                </p>
              )}
              <TextInput
                id={`ingredient-${row.key}`} label="Ingredient" className="col-span-3 sm:col-span-1" list="ingredient-options" maxLength={120} required
                aria-describedby={row.source === undefined ? undefined : `source-${row.key}`}
                value={row.name} onChange={(event) => editIngredient(row.key, { name: event.target.value })}
              />
              <TextInput
                label="Quantity" inputMode="decimal" maxLength={16} required value={row.quantity}
                aria-describedby={row.source === undefined ? undefined : `source-${row.key}`}
                onChange={(event) => editIngredient(row.key, { quantity: event.target.value })}
              />
              <Choice label="Unit" options={units} value={row.unit} onChange={(unit) => editIngredient(row.key, { unit: unit as IngredientUnit })} />
              <Button
                aria-label="Remove ingredient" className="px-3" disabled={pending || ingredients.length < 2}
                onClick={() => changeRows((form) => ({ ingredients: form.ingredients.filter(({ key }) => key !== row.key) }),
                  neighbor(ingredients, index, 'ingredient', 'add-ingredient'))}
              ><Trash2 aria-hidden="true" /><span className="max-sm:hidden">Remove</span></Button>
            </div>
          ))}
          <Button
            id="add-ingredient" className="justify-self-start" disabled={pending}
            onClick={() => {
              const added = ingredientRow();
              changeRows((form) => ({ ingredients: [...form.ingredients, added] }), `ingredient-${added.key}`);
            }}
          ><Plus aria-hidden="true" />Add ingredient</Button>
          {suggestions.isError && (
            <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
              The names of known ingredients could not load.
              <button type="button" className="text-link min-h-11 cursor-pointer fine:min-h-0" onClick={() => void suggestions.refetch()}>Try again</button>
            </p>
          )}
          <datalist id="ingredient-options">{suggestions.data?.map((option) => <option key={option} value={option} />)}</datalist>
        </fieldset>

        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-3 font-semibold">Preparation</legend>
          {steps.map((row, index) => (
            <div key={row.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
              <TextArea
                id={`step-${row.key}`} label="Instruction" rows={2} maxLength={4000} required value={row.text}
                onChange={(event) => draft.change((form) => ({
                  steps: form.steps.map((step) => step.key === row.key ? { ...step, text: event.target.value } : step),
                }))}
              />
              <Button
                aria-label="Remove preparation step" className="px-3" disabled={pending}
                onClick={() => changeRows((form) => ({ steps: form.steps.filter(({ key }) => key !== row.key) }), neighbor(steps, index, 'step', 'add-step'))}
              ><Trash2 aria-hidden="true" /><span className="max-sm:hidden">Remove</span></Button>
            </div>
          ))}
          <Button
            id="add-step" className="justify-self-start" disabled={pending}
            onClick={() => {
              const added = stepRow();
              changeRows((form) => ({ steps: [...form.steps, added] }), `step-${added.key}`);
            }}
          ><Plus aria-hidden="true" />Add preparation step</Button>
        </fieldset>

        <Message role="status">{message}</Message>
        <div className="flex flex-wrap gap-2 border-t border-line pt-4">
          <Button type="submit" look="primary" disabled={pending}>Save recipe</Button>
          <LinkButton href={recipe ? `#recipes/${recipe.id}` : '#recipes'}>Cancel</LinkButton>
          {recipe && isOutdated(save.error) && <Button disabled={pending} onClick={() => void reload()}>Reload latest recipe</Button>}
        </div>
      </Form>
    </Panel>
  );
}
