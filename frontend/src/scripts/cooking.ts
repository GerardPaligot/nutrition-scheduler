import { api, ApiError } from './api';
import { batchWarning, cookingRoute, portionLabel, type Batch, type CookingWeek } from './batch-model';
import { formatQuantity } from './recipe-model';
import { addDays, dayLabel, weekLabel, weekRoute } from './planner-model';

const view = document.querySelector<HTMLElement>('#cooking-view')!;
const list = document.querySelector<HTMLElement>('#batch-list')!;
const range = document.querySelector<HTMLElement>('#cooking-range')!;
const previous = document.querySelector<HTMLAnchorElement>('#previous-cooking-week')!;
const next = document.querySelector<HTMLAnchorElement>('#next-cooking-week')!;
const empty = document.querySelector<HTMLElement>('#no-batches')!;

interface CookingContext {
  current(): boolean;
  csrfToken: string;
  showFault(error: unknown): void;
  navigate(route: string): void;
}

export function hideCooking() {
  view.hidden = true;
  list.replaceChildren();
}

export async function showCooking(route: string, context: CookingContext) {
  const [, date, selected] = route.split('/');
  const week = await api<CookingWeek>(date ? `/batches?week=${encodeURIComponent(date)}` : '/batches');
  if (!context.current()) return;
  if (selected && !week.batches.some((batch) => batch.id === Number(selected))) {
    const batch = await api<Batch>(`/batches/${encodeURIComponent(selected)}`);
    if (context.current()) context.navigate(cookingRoute(batch.cookDate, batch.id));
    return;
  }
  range.textContent = weekLabel(week.weekStart);
  for (const [link, offset] of [[previous, -7], [next, 7]] as const) {
    const day = addDays(week.weekStart, offset);
    link.hidden = !/^(?!0000)[0-9]{4}-/.test(day);
    link.href = `#${cookingRoute(day)}`;
  }
  empty.hidden = week.batches.length > 0;
  list.replaceChildren(...week.batches.map((batch) => renderBatch(batch, Number(selected) === batch.id, context, week.today)));
  view.hidden = false;
}

function renderBatch(batch: Batch, opened: boolean, context: CookingContext, today: string) {
  const card = document.createElement('details');
  card.className = 'card batch-card';
  card.open = opened;
  const title = document.createElement('summary');
  const state = batch.cookedYield === null ? 'Planned' : 'Cooked';
  title.textContent = `${batch.name} · ${dayLabel(batch.cookDate)} · ${portionLabel(batch.portions.yield)}`;
  const meals = document.createElement('ul');
  meals.className = 'batch-servings';
  for (const meal of batch.meals) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = `#${weekRoute(meal.date)}`;
    link.textContent = `${dayLabel(meal.date)} ${meal.slot === 'LUNCH' ? 'lunch' : 'dinner'}`;
    item.append(link, document.createTextNode(` · ${portionLabel(meal.portions)}`));
    if (meal.beforeCookDate) {
      const warning = document.createElement('span');
      warning.className = 'batch-warning';
      warning.textContent = ' · Meal is before the cook date';
      item.append(warning);
    }
    meals.append(item);
  }
  const label = document.createElement('h3');
  label.textContent = 'Linked meals';
  const totals = document.createElement('p');
  totals.className = 'batch-totals';
  totals.textContent = `${state} yield: ${portionLabel(batch.portions.yield)} · ${batch.portions.allocated} allocated · ${batch.portions.unassigned} unassigned`;
  card.append(title, totals);
  const warning = batchWarning(batch);
  if (warning) {
    const line = document.createElement('p');
    line.className = 'batch-warning';
    line.textContent = warning;
    card.append(line);
  }
  card.append(label, meals);
  if (!batch.meals.length) {
    const empty = document.createElement('p');
    empty.textContent = 'No linked meals';
    card.append(empty);
  }
  if (batch.snapshot) card.append(recipeSnapshot(batch));
  else {
    card.append(batchForm(batch, context));
    if (batch.portions.yield > 0) card.append(markCookedForm(batch, context, today));
  }
  return card;
}

function batchForm(batch: Batch, context: CookingContext) {
  const form = document.createElement('form');
  form.className = 'batch-form';
  const date = document.createElement('input');
  date.type = 'date';
  date.value = batch.cookDate;
  date.required = true;
  date.min = '0001-01-01';
  date.max = '9999-12-31';
  const fixed = document.createElement('input');
  fixed.type = 'checkbox';
  fixed.checked = batch.fixedYield !== null;
  const fixedLabel = fieldLabel('Set fixed yield', fixed);
  fixedLabel.className = 'option-label';
  const portions = document.createElement('input');
  portions.type = 'number';
  portions.min = '1';
  portions.max = '2147483647';
  portions.required = true;
  portions.value = String(batch.fixedYield ?? Math.max(1, batch.portions.yield));
  const yieldLabel = fieldLabel('Fixed yield', portions);
  function updateYieldInput() {
    yieldLabel.hidden = !fixed.checked;
    portions.disabled = !fixed.checked;
  }
  fixed.addEventListener('change', updateYieldInput);
  const message = document.createElement('p');
  message.className = 'notice';
  message.setAttribute('role', 'alert');
  message.hidden = true;
  const actions = document.createElement('div');
  actions.className = 'form-actions';
  const save = document.createElement('button');
  save.textContent = 'Save batch';
  actions.append(save);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'secondary';
  remove.textContent = 'Remove batch';
  if (!batch.meals.length) actions.append(remove);
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'secondary';
  refresh.textContent = 'Reload batch';
  refresh.hidden = true;
  refresh.addEventListener('click', () => context.navigate(cookingRoute(batch.cookDate, batch.id)));
  actions.append(refresh);
  form.append(fieldLabel('Cook date', date), fixedLabel, yieldLabel, actions, message);
  updateYieldInput();

  async function write(method: 'PUT' | 'DELETE', body?: unknown) {
    save.disabled = remove.disabled = true;
    message.hidden = true;
    const path = `/batches/${batch.id}${method === 'DELETE' ? `?version=${batch.version}` : ''}`;
    try {
      const saved = await api<Batch | undefined>(path, method, body, context.csrfToken);
      if (context.current()) context.navigate(cookingRoute(saved?.cookDate ?? batch.cookDate, saved?.id));
    } catch (error) {
      if (!context.current()) return;
      if (error instanceof ApiError && error.status === 401) context.showFault(error);
      else {
        message.textContent = error instanceof ApiError ? error.message : 'The server is unavailable. Try again.';
        message.hidden = false;
        refresh.hidden = !(error instanceof ApiError && [404, 409].includes(error.status));
      }
    } finally {
      save.disabled = remove.disabled = false;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void write('PUT', { cookDate: date.value, fixedYield: fixed.checked ? Number(portions.value) : null, version: batch.version });
  });
  remove.addEventListener('click', () => {
    if (window.confirm('Remove this planned batch?')) void write('DELETE');
  });
  return form;
}

function fieldLabel(text: string, input: HTMLInputElement) {
  const label = document.createElement('label');
  label.append(input.type === 'checkbox' ? input : text, input.type === 'checkbox' ? text : input);
  return label;
}

function recipeSnapshot(batch: Batch) {
  const section = document.createElement('section');
  const heading = document.createElement('h3');
  heading.textContent = 'Recipe at cooking';
  const basis = document.createElement('p');
  const snapshot = batch.snapshot!;
  basis.textContent = `Recipe yield: ${portionLabel(snapshot.basePortions)} · Planned at cooking: ${portionLabel(batch.preparedPortions!)}`;
  const ingredients = document.createElement('ul');
  ingredients.className = 'batch-servings';
  for (const line of snapshot.ingredients) {
    const item = document.createElement('li');
    item.textContent = `${formatQuantity(line)} ${line.name}`;
    ingredients.append(item);
  }
  section.append(heading, basis, ingredients);
  return section;
}

function markCookedForm(batch: Batch, context: CookingContext, today: string) {
  const details = document.createElement('details');
  details.className = 'mark-cooked';
  const heading = document.createElement('summary');
  heading.textContent = 'Mark cooked';
  const form = document.createElement('form');
  form.className = 'batch-form';
  const date = document.createElement('input');
  date.type = 'date';
  date.min = '0001-01-01';
  date.max = today;
  date.value = batch.cookDate <= today ? batch.cookDate : today;
  date.required = true;
  const yieldInput = document.createElement('input');
  yieldInput.type = 'number';
  yieldInput.min = '1';
  yieldInput.max = '2147483647';
  yieldInput.value = String(batch.portions.yield);
  yieldInput.required = true;
  const save = document.createElement('button');
  save.textContent = 'Save cooked batch';
  const status = document.createElement('p');
  status.className = 'notice';
  status.setAttribute('role', 'alert');
  status.hidden = true;
  const refresh = document.createElement('button');
  refresh.className = 'secondary';
  refresh.type = 'button';
  refresh.textContent = 'Reload batch';
  refresh.hidden = true;
  refresh.addEventListener('click', () => context.navigate(cookingRoute(batch.cookDate, batch.id)));
  const actions = document.createElement('div');
  actions.className = 'form-actions';
  actions.append(save, refresh);
  form.append(fieldLabel('Actual cook date', date), fieldLabel('Cooked yield', yieldInput), actions, status);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    save.disabled = true;
    status.hidden = true;
    try {
      const saved = await api<Batch>(`/batches/${batch.id}/cook`, 'POST', {
        cookDate: date.value, cookedYield: Number(yieldInput.value), version: batch.version,
      }, context.csrfToken);
      if (context.current()) context.navigate(cookingRoute(saved.cookDate, saved.id));
    } catch (error) {
      if (!context.current()) return;
      if (error instanceof ApiError && error.status === 401) context.showFault(error);
      else {
        status.textContent = error instanceof ApiError ? error.message : 'The server is unavailable. Try again.';
        status.hidden = false;
        refresh.hidden = !(error instanceof ApiError && [404, 409].includes(error.status));
      }
    } finally {
      save.disabled = false;
    }
  });
  details.append(heading, form);
  return details;
}
