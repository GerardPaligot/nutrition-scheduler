import { api } from './api';
import { cookingRoute, portionLabel } from './batch-model';
import { dayLabel, mealSlots, weekRoute } from './planner-model';
import { formatQuantity } from './recipe-model';
import { shoppingEndpoint, shoppingRangeProblem, shoppingRoute, type ShoppingList } from './shopping-model';

const view = document.querySelector<HTMLElement>('#shopping-view')!;
const form = document.querySelector<HTMLFormElement>('#shopping-range')!;
const start = form.querySelector<HTMLInputElement>('[name=start]')!;
const end = form.querySelector<HTMLInputElement>('[name=end]')!;
const problem = document.querySelector<HTMLElement>('#shopping-problem')!;
const ingredients = document.querySelector<HTMLElement>('#shopping-ingredients')!;
const table = document.querySelector<HTMLTableElement>('#shopping-table')!;
const empty = document.querySelector<HTMLElement>('#shopping-empty')!;
const batches = document.querySelector<HTMLUListElement>('#shopping-batches')!;
const batchCard = document.querySelector<HTMLElement>('#shopping-batches-card')!;
const unbatched = document.querySelector<HTMLUListElement>('#shopping-unbatched')!;
const unbatchedCard = document.querySelector<HTMLElement>('#shopping-unbatched-card')!;
let active: { current(): boolean; navigate(route: string): void } | undefined;

export function hideShopping() {
  active = undefined;
  view.hidden = true;
  form.reset();
  problem.hidden = true;
  ingredients.replaceChildren();
  batches.replaceChildren();
  unbatched.replaceChildren();
}

export async function showShopping(route: string, context: NonNullable<typeof active>) {
  const list = await api<ShoppingList>(shoppingEndpoint(route));
  if (!context.current()) return;
  active = context;
  start.value = list.start;
  end.value = list.end;
  ingredients.replaceChildren(...list.ingredients.map((ingredient) => {
    const row = document.createElement('tr');
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = ingredient.name;
    const amount = document.createElement('td');
    amount.textContent = formatQuantity(ingredient);
    row.append(name, amount);
    return row;
  }));
  table.hidden = list.ingredients.length === 0;
  empty.hidden = !table.hidden;
  batches.replaceChildren(...list.batches.map((batch) => {
    const row = linkedItem(batch.name, cookingRoute(batch.cookDate, batch.id),
      `${dayLabel(batch.cookDate)} · ${portionLabel(batch.plannedPortions)}`);
    if (batch.shortage > 0) {
      const warning = document.createElement('span');
      warning.className = 'batch-warning';
      warning.textContent = `Short by ${portionLabel(batch.shortage)}`;
      row.append(warning);
    }
    return row;
  }));
  batchCard.hidden = list.batches.length === 0;
  unbatched.replaceChildren(...list.unbatchedMeals.map((meal) => {
    const slot = mealSlots.find(([value]) => value === meal.slot)![1];
    return linkedItem(meal.recipeName, weekRoute(meal.date), `${dayLabel(meal.date)} · ${slot}`);
  }));
  unbatchedCard.hidden = list.unbatchedMeals.length === 0;
  view.hidden = false;
}

function linkedItem(name: string, route: string, detail: string) {
  const item = document.createElement('li');
  const link = document.createElement('a');
  link.textContent = name;
  link.href = `#${route}`;
  const date = document.createElement('span');
  date.className = 'muted';
  date.textContent = detail;
  item.append(link, date);
  return item;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const range = { start: start.value, end: end.value };
  problem.textContent = shoppingRangeProblem(range);
  problem.hidden = !problem.textContent;
  if (problem.hidden) active?.navigate(shoppingRoute(range));
});
