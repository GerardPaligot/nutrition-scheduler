import { api, ApiError } from './api';
import { formatQuantity, ingredientUnits, toRecipeDraft, type IngredientLine, type IngredientUnit, type Recipe, type RecipeSummary } from './recipe-model';

const listView = document.querySelector<HTMLElement>('#recipe-list-view')!;
const detailView = document.querySelector<HTMLElement>('#recipe-detail-view')!;
const editorView = document.querySelector<HTMLElement>('#recipe-editor-view')!;
const list = document.querySelector<HTMLUListElement>('#recipe-list')!;
const empty = document.querySelector<HTMLElement>('#empty-recipes')!;
const form = document.querySelector<HTMLFormElement>('#recipe-form')!;
const recipeName = form.querySelector<HTMLInputElement>('[name=name]')!;
const portions = form.querySelector<HTMLInputElement>('[name=basePortions]')!;
const ingredients = document.querySelector<HTMLElement>('#ingredient-rows')!;
const steps = document.querySelector<HTMLElement>('#step-rows')!;
const options = document.querySelector<HTMLDataListElement>('#ingredient-options')!;
const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
const reload = document.querySelector<HTMLButtonElement>('#reload-recipe')!;
const cancel = document.querySelector<HTMLAnchorElement>('#cancel-recipe')!;

interface RecipeViewContext {
  csrfToken: string;
  current(): boolean;
  showNotice(message?: string): void;
  showFault(error: unknown): void;
  navigate(route: string): void;
}

let editor: { recipe?: Recipe; context: RecipeViewContext } | undefined;

export function hideRecipeViews() {
  listView.hidden = detailView.hidden = editorView.hidden = true;
  reload.hidden = true;
  form.reset();
  list.replaceChildren();
  ingredients.replaceChildren();
  steps.replaceChildren();
  options.replaceChildren();
  document.querySelector('#recipe-title')!.textContent = '';
  document.querySelector('#recipe-yield')!.textContent = '';
  document.querySelector('#recipe-ingredients')!.replaceChildren();
  document.querySelector('#recipe-steps')!.replaceChildren();
  editor = undefined;
}

export async function showRecipeRoute(route: string, context: RecipeViewContext) {
  if (route === 'recipes') {
    const recipes = await api<RecipeSummary[]>('/recipes');
    if (!context.current()) return;
    empty.hidden = recipes.length > 0;
    list.replaceChildren(...recipes.map((recipe) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      const yieldText = document.createElement('span');
      link.href = `#recipes/${recipe.id}`;
      link.textContent = recipe.name;
      yieldText.className = 'muted';
      yieldText.textContent = `${recipe.basePortions} portions`;
      item.append(link, yieldText);
      return item;
    }));
    listView.hidden = false;
    return;
  }

  if (route === 'recipes/new') {
    const names = await api<string[]>('/ingredients');
    if (context.current()) showEditor(names, context);
    return;
  }

  const match = route.match(/^recipes\/([1-9][0-9]*)(\/edit)?$/);
  if (!match) {
    context.navigate('recipes');
    return;
  }
  const [, id, editing] = match;
  if (editing) {
    const [recipe, names] = await Promise.all([
      api<Recipe>(`/recipes/${id}`), api<string[]>('/ingredients'),
    ]);
    if (context.current()) showEditor(names, context, recipe);
  } else {
    const recipe = await api<Recipe>(`/recipes/${id}`);
    if (context.current()) showDetail(recipe);
  }
}

function showDetail(recipe: Recipe) {
  document.querySelector('#recipe-title')!.textContent = recipe.name;
  document.querySelector('#recipe-yield')!.textContent = `${recipe.basePortions} portions`;
  document.querySelector<HTMLAnchorElement>('#edit-recipe')!.href = `#recipes/${recipe.id}/edit`;
  const items = recipe.ingredients.map((line) => {
    const item = document.createElement('li');
    const quantity = document.createElement('span');
    quantity.textContent = formatQuantity(line);
    item.append(quantity, document.createTextNode(line.name));
    return item;
  });
  document.querySelector('#recipe-ingredients')!.replaceChildren(...items);
  document.querySelector('#detail-steps')!.toggleAttribute('hidden', recipe.steps.length === 0);
  document.querySelector('#recipe-steps')!.replaceChildren(...recipe.steps.map((step) => {
    const item = document.createElement('li');
    item.textContent = step;
    return item;
  }));
  detailView.hidden = false;
}

function showEditor(names: string[], context: RecipeViewContext, recipe?: Recipe) {
  editor = { context, recipe };
  submit.disabled = false;
  document.querySelector('#recipe-editor-title')!.textContent = recipe ? 'Edit recipe' : 'Add recipe';
  cancel.href = recipe ? `#recipes/${recipe.id}` : '#recipes';
  recipeName.value = recipe?.name ?? '';
  portions.value = recipe ? String(recipe.basePortions) : '';
  options.replaceChildren(...names.map((name) => new Option(name)));
  if (recipe) {
    recipe.ingredients.forEach(addIngredient);
    recipe.steps.forEach(addStep);
  } else {
    addIngredient();
  }
  editorView.hidden = false;
  recipeName.focus();
}

function field(text: string, fieldInput: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
  const label = document.createElement('label');
  label.append(text, fieldInput);
  return label;
}

function removeRow(text: string, container: HTMLElement, row: HTMLElement, minimum = 0) {
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'secondary';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', text);
  remove.addEventListener('click', () => {
    if (container.children.length > minimum) {
      const next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector<HTMLElement>('input, textarea');
      row.remove();
      (next ?? (container === ingredients ? addIngredientButton : addStepButton)).focus();
      syncIngredientRemoval();
    }
  });
  return remove;
}

const addIngredientButton = document.querySelector<HTMLButtonElement>('#add-ingredient')!;
const addStepButton = document.querySelector<HTMLButtonElement>('#add-step')!;

function syncIngredientRemoval() {
  ingredients.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
    button.disabled = ingredients.children.length < 2;
  });
}

function addIngredient(line?: IngredientLine) {
  const row = document.createElement('div');
  row.className = 'ingredient-row';
  const name = document.createElement('input');
  name.name = 'ingredient';
  name.required = true;
  name.maxLength = 120;
  name.value = line?.name ?? '';
  name.setAttribute('list', 'ingredient-options');
  const quantity = document.createElement('input');
  quantity.name = 'quantity';
  quantity.inputMode = 'decimal';
  quantity.required = true;
  quantity.maxLength = 16;
  quantity.value = line?.quantity ?? '';
  const unit = document.createElement('select');
  unit.name = 'unit';
  ingredientUnits.forEach(([value, label]) => unit.add(new Option(label, value)));
  unit.value = line?.unit ?? 'COUNT';
  const remove = removeRow('Remove ingredient', ingredients, row, 1);
  row.append(field('Ingredient', name), field('Quantity', quantity), field('Unit', unit), remove);
  ingredients.append(row);
  syncIngredientRemoval();
  return name;
}

function addStep(text = '') {
  const row = document.createElement('div');
  row.className = 'step-row';
  const input = document.createElement('textarea');
  input.name = 'step';
  input.rows = 2;
  input.maxLength = 4000;
  input.required = true;
  input.value = text;
  row.append(field('Instruction', input), removeRow('Remove preparation step', steps, row));
  steps.append(row);
  return input;
}

addIngredientButton.addEventListener('click', () => addIngredient().focus());
addStepButton.addEventListener('click', () => addStep().focus());

reload.addEventListener('click', () => {
  if (editor?.recipe) editor.context.navigate(`recipes/${editor.recipe.id}/edit`);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const opened = editor;
  if (!opened) return;
  const { recipe, context } = opened;
  const ingredientLines = Array.from(ingredients.children, (row) => ({
    name: row.querySelector<HTMLInputElement>('[name=ingredient]')!.value,
    quantity: row.querySelector<HTMLInputElement>('[name=quantity]')!.value,
    unit: row.querySelector<HTMLSelectElement>('[name=unit]')!.value as IngredientUnit,
  }));
  const preparation = Array.from(steps.querySelectorAll('textarea'), (input) => input.value);
  const body = toRecipeDraft(recipeName.value, portions.value, ingredientLines, preparation, recipe?.version);
  context.showNotice();
  submit.disabled = true;
  try {
    const saved = await api<Recipe>(recipe ? `/recipes/${recipe.id}` : '/recipes', recipe ? 'PUT' : 'POST',
      body, context.csrfToken);
    if (context.current()) context.navigate(`recipes/${saved.id}`);
  } catch (error) {
    if (!context.current()) return;
    if (error instanceof ApiError && error.status === 409) reload.hidden = false;
    context.showFault(error);
  } finally {
    if (context.current()) submit.disabled = false;
  }
});
