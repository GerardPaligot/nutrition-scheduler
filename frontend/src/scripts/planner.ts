import { api, ApiError, type HouseholdMember } from './api';
import { batchChoices, cookingRoute, type Batch } from './batch-model';
import type { RecipeSummary } from './recipe-model';
import { addDays, dayLabel, mealSlots, weekDates, weekLabel, weekRoute, groupDinerIds, plannedPortions, type DinerGroup, type MealAssignment, type MealSlot, type PlannedWeek } from './planner-model';

const view = document.querySelector<HTMLElement>('#planner-view')!;
const range = document.querySelector<HTMLElement>('#planner-range')!;
const days = document.querySelector<HTMLElement>('#planner-days')!;
const previous = document.querySelector<HTMLAnchorElement>('#previous-week')!;
const next = document.querySelector<HTMLAnchorElement>('#next-week')!;
const moveMessage = document.querySelector<HTMLElement>('#planner-move')!;
const moveText = document.querySelector<HTMLElement>('#planner-move-text')!;
const moveLink = document.querySelector<HTMLAnchorElement>('#planner-move-link')!;
let weekRequest = 0;

interface PlannerContext {
  current(): boolean;
  csrfToken: string;
  showFault(error: unknown): void;
}

export function hidePlanner() {
  weekRequest++;
  view.hidden = true;
  range.textContent = '';
  moveMessage.hidden = true;
  days.replaceChildren();
  clearEditor();
}

export async function showPlanner(route: string, context: PlannerContext, savedDate?: string) {
  const request = ++weekRequest;
  const date = route.split('/')[1];
  const week = await api<PlannedWeek>(date ? `/planner?week=${encodeURIComponent(date)}` : '/planner');
  if (!context.current() || request !== weekRequest) return;

  range.textContent = weekLabel(week.weekStart);
  weekLink(previous, addDays(week.weekStart, -7));
  weekLink(next, addDays(week.weekStart, 7));
  const dates = weekDates(week.weekStart);
  days.replaceChildren(...dates.map((day) => renderDay(day, week, route, context)));
  moveMessage.hidden = true;
  if (savedDate && !dates.includes(savedDate)) {
    moveText.textContent = `Meal scheduled for ${dayLabel(savedDate)}.`;
    moveLink.href = `#${weekRoute(savedDate)}`;
    moveMessage.hidden = false;
  }
  view.hidden = false;
}

function weekLink(link: HTMLAnchorElement, date: string) {
  link.hidden = !/^(?!0000)[0-9]{4}-/.test(date);
  link.href = `#${weekRoute(date)}`;
}

function renderDay(date: string, week: PlannedWeek, route: string, context: PlannerContext) {
  const day = document.createElement('section');
  day.className = 'planned-day';
  const label = dayLabel(date);
  day.setAttribute('aria-label', label);
  const heading = document.createElement('h3');
  const time = document.createElement('time');
  time.dateTime = date;
  time.textContent = label;
  if (date === week.today) time.setAttribute('aria-current', 'date');
  heading.append(time);
  day.append(heading);

  for (const [slot, title] of mealSlots) {
    const panel = document.createElement('section');
    panel.className = 'meal-slot';
    panel.setAttribute('aria-label', title);
    const heading = document.createElement('h4');
    heading.textContent = title;
    panel.append(heading);

    const assignments = week.meals.filter((meal) => meal.date === date && meal.slot === slot);
    if (assignments.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No meal planned';
      panel.append(empty);
    } else {
      const list = document.createElement('ul');
      list.className = 'meal-list';
      list.append(...assignments.map((meal) => renderMeal(meal, route, context)));
      panel.append(list);
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'secondary add-meal';
    add.textContent = 'Add meal';
    add.addEventListener('click', () => { void openEditor(date, slot, route, context); });
    panel.append(add);
    day.append(panel);
  }
  return day;
}

function renderMeal(meal: MealAssignment, route: string, context: PlannerContext) {
  const item = document.createElement('li');
  const name = document.createElement('strong');
  name.textContent = meal.recipeName;
  const diners = document.createElement('p');
  diners.textContent = meal.diners.map((diner) => diner.name).join(', ');
  const portions = document.createElement('p');
  portions.className = 'muted';
  portions.textContent = `${meal.portions} ${meal.portions === 1 ? 'portion' : 'portions'}`;
  const details = document.createElement('div');
  details.append(name, diners, portions);
  if (meal.batchId !== null && meal.cookDate !== null) {
    const batch = document.createElement('a');
    batch.href = `#${cookingRoute(meal.cookDate, meal.batchId)}`;
    batch.textContent = `Batch · ${dayLabel(meal.cookDate)}`;
    details.append(batch);
    if (meal.beforeCookDate) {
      const warning = document.createElement('p');
      warning.className = 'batch-warning';
      warning.textContent = 'Meal is before the cook date';
      details.append(warning);
    }
  }
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'secondary';
  edit.textContent = 'Edit';
  edit.setAttribute('aria-label', `Edit ${meal.recipeName}`);
  edit.addEventListener('click', () => { void openEditor(meal.date, meal.slot, route, context, meal); });
  item.append(details, edit);
  return item;
}

const dialog = document.querySelector<HTMLDialogElement>('#meal-editor')!;
const form = document.querySelector<HTMLFormElement>('#meal-form')!;
const fields = document.querySelector<HTMLFieldSetElement>('#meal-fields')!;
const message = document.querySelector<HTMLElement>('#meal-editor-message')!;
const mealDate = form.querySelector<HTMLInputElement>('[name=date]')!;
const mealSlot = form.querySelector<HTMLSelectElement>('[name=slot]')!;
const recipe = form.querySelector<HTMLSelectElement>('[name=recipe]')!;
const recipeLabel = recipe.closest('label')!;
const diners = document.querySelector<HTMLElement>('#meal-diners')!;
const batchSelect = form.querySelector<HTMLSelectElement>('[name=batch]')!;
const cookDate = form.querySelector<HTMLInputElement>('[name=cookDate]')!;
const cookDateLabel = document.querySelector<HTMLElement>('#new-cook-date')!;
const custom = form.querySelector<HTMLInputElement>('[name=custom]')!;
const portions = form.querySelector<HTMLInputElement>('[name=portions]')!;
const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
const cancel = document.querySelector<HTMLButtonElement>('#cancel-meal')!;
const remove = document.querySelector<HTMLButtonElement>('#remove-meal')!;
const reload = document.querySelector<HTMLButtonElement>('#reload-week')!;
const editorTitle = document.querySelector<HTMLElement>('#meal-editor-title')!;

interface MealEditor {
  route: string;
  context: PlannerContext;
  members: HouseholdMember[];
  batches: Batch[];
  meal?: MealAssignment;
}
let editor: MealEditor | undefined;

function editorMessage(text = '') {
  message.textContent = text;
  message.hidden = text === '';
}

function clearEditor() {
  editor = undefined;
  if (dialog.open) dialog.close();
  form.reset();
  cancel.disabled = remove.disabled = false;
  recipe.replaceChildren();
  batchSelect.replaceChildren();
  recipe.disabled = recipeLabel.hidden = false;
  cookDateLabel.hidden = true;
  diners.replaceChildren();
}

function selectedDiners() {
  return Array.from(diners.querySelectorAll<HTMLInputElement>('input:checked'), (input) => Number(input.value));
}

function updatePortionField() {
  portions.readOnly = !custom.checked;
  if (!custom.checked) portions.value = String(plannedPortions(selectedDiners(), null));
}

async function openEditor(date: string, slot: MealSlot, route: string, context: PlannerContext, meal?: MealAssignment) {
  const opened: MealEditor = { route, context, members: [], batches: [], meal };
  editor = opened;
  mealDate.value = date;
  mealSlot.value = slot;
  cookDate.value = date;
  editorTitle.textContent = meal ? 'Edit meal' : 'Add meal';
  reload.hidden = true;
  remove.hidden = !meal;
  remove.disabled = true;
  editorMessage();
  updatePortionField();
  fields.disabled = true;
  submit.disabled = true;
  dialog.showModal();

  try {
    const [recipes, members, batches] = await Promise.all([
      api<RecipeSummary[]>('/recipes'), api<HouseholdMember[]>('/members'), api<Batch[]>('/batches/options'),
    ]);
    if (editor !== opened) return;
    opened.members = members;
    opened.batches = batches;
    recipe.replaceChildren(new Option('Choose a recipe', ''), ...recipes.map((item) => new Option(item.name, String(item.id))));
    const batch = batches.find((batch) => batch.id === meal?.batchId);
    const recipeId = meal?.recipeId ?? batch?.recipeId;
    if (recipeId != null) recipe.value = String(recipeId);
    updateBatchChoices(String(meal?.batchId ?? ''));
    const existingDiners = new Set(meal?.diners.map((diner) => diner.id));
    diners.replaceChildren(...members.map((member) => {
      const label = document.createElement('label');
      label.className = 'option-label';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = String(member.id);
      input.checked = existingDiners.has(member.id);
      label.append(input, member.name);
      return label;
    }));
    if ((!recipes.length && !batchChoices(batches, 0, meal?.batchId).length) || !members.length) {
      editorMessage('Add at least one diner and a recipe or cooked batch before planning a meal.');
      return;
    }
    if (meal?.portionOverride != null) {
      custom.checked = true;
      portions.value = String(meal.portionOverride);
    }
    updatePortionField();
    fields.disabled = false;
    submit.disabled = false;
    remove.disabled = false;
    (recipe.disabled ? batchSelect : recipe).focus();
  } catch (error) {
    if (editor === opened) showEditorError(error, context);
  }
}

function updateBatchChoices(selected: string) {
  if (!editor) return;
  const eligible = batchChoices(editor.batches, Number(recipe.value), editor.meal?.batchId);
  batchSelect.replaceChildren(new Option('No batch', ''), new Option('Plan a new batch', 'new'),
    ...eligible.map((batch) => new Option(
      `${batch.cookedYield === null ? '' : 'Cooked · '}${batch.name} · ${dayLabel(batch.cookDate)} · #${batch.id}`, String(batch.id),
    )));
  if (Array.from(batchSelect.options).some((option) => option.value === selected)) batchSelect.value = selected;
  updateBatchFields();
}

function updateBatchFields() {
  const selected = editor?.batches.find((batch) => batch.id === Number(batchSelect.value));
  const usesCookedBatch = selected != null && selected.cookedYield !== null;
  recipe.disabled = recipeLabel.hidden = usesCookedBatch;
  cookDateLabel.hidden = batchSelect.value !== 'new';
  cookDate.required = !cookDateLabel.hidden;
}

recipe.addEventListener('change', () => updateBatchChoices(batchSelect.value));
batchSelect.addEventListener('change', updateBatchFields);

function showEditorError(error: unknown, context: PlannerContext) {
  if (error instanceof ApiError && error.status === 401) context.showFault(error);
  else editorMessage(error instanceof ApiError ? error.message : 'The server is unavailable. Try again.');
}

cancel.addEventListener('click', clearEditor);
dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  if (!cancel.disabled) clearEditor();
});
diners.addEventListener('change', updatePortionField);
custom.addEventListener('change', updatePortionField);
for (const button of form.querySelectorAll<HTMLButtonElement>('[data-diner-group]')) {
  button.addEventListener('click', () => {
    if (!editor) return;
    const chosen = groupDinerIds(button.dataset.dinerGroup as DinerGroup, editor.members);
    for (const input of diners.querySelectorAll<HTMLInputElement>('input')) {
      input.checked = chosen.includes(Number(input.value));
    }
    updatePortionField();
  });
}

async function commitMeal(opened: MealEditor, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
  const { context, route, meal } = opened;
  if (method !== 'POST' && !meal) return;
  const itemPath = meal ? `/planner/meals/${meal.id}` : '/planner/meals';
  const path = method === 'DELETE' ? `${itemPath}?version=${meal!.version}` : itemPath;
  editorMessage();
  fields.disabled = submit.disabled = remove.disabled = cancel.disabled = reload.disabled = true;
  let saved: MealAssignment | undefined;
  try {
    saved = await api<MealAssignment | undefined>(path, method, body, context.csrfToken);
  } catch (error) {
    if (editor === opened) {
      showEditorError(error, context);
      if (error instanceof ApiError && [404, 409].includes(error.status)) reload.hidden = false;
      fields.disabled = submit.disabled = remove.disabled = cancel.disabled = reload.disabled = false;
    }
    return;
  }
  if (editor !== opened) return;
  clearEditor();
  await showPlanner(route, context, saved?.date).catch(context.showFault);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const opened = editor;
  if (!opened) return;
  const dinerIds = selectedDiners();
  if (dinerIds.length === 0) {
    editorMessage('Select at least one diner.');
    return;
  }

  const body = {
    date: mealDate.value,
    slot: mealSlot.value as MealSlot,
    recipeId: batchSelect.value && batchSelect.value !== 'new' ? null : Number(recipe.value),
    batchId: batchSelect.value && batchSelect.value !== 'new' ? Number(batchSelect.value) : null,
    newCookDate: batchSelect.value === 'new' ? cookDate.value : null,
    dinerIds,
    portionOverride: custom.checked ? Number(portions.value) : null,
    version: opened.meal?.version,
  };
  await commitMeal(opened, opened.meal ? 'PUT' : 'POST', body);
});

remove.addEventListener('click', () => {
  if (editor?.meal && window.confirm('Remove this meal from the plan?')) void commitMeal(editor, 'DELETE');
});

reload.addEventListener('click', () => {
  if (!editor) return;
  const { route, context } = editor;
  clearEditor();
  void showPlanner(route, context).catch(context.showFault);
});
