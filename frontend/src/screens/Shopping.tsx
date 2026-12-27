import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { DateInput, Form } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, LinkButton, Message, Panel, Status } from '../components/ui';
import { queries } from '../data';
import { navigate } from '../route';
import { cookingRoute, portionLabel } from '../scripts/batch-model';
import { dayLabel, mealSlots, weekRoute } from '../scripts/planner-model';
import { formatQuantity } from '../scripts/recipe-model';
import { shoppingRangeProblem, shoppingRoute, type ShoppingList, type ShoppingRange } from '../scripts/shopping-model';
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
      <Loaded query={list}>{(data) => <Results list={data} />}</Loaded>
    </section>
  );
}

function Results({ list }: { list: ShoppingList }) {
  const notes = list.batches.length > 0 || list.unbatchedMeals.length > 0;
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] items-start gap-4 ${notes ? 'lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}`}>
      <Panel title="Ingredients required">
        {list.ingredients.length === 0 ? <Empty>No ingredients required for this date range.</Empty> : (
          <table className="w-full border-collapse text-left">
            <thead className="text-sm text-muted">
              <tr className="border-b border-line"><th scope="col" className="px-4 py-2 font-medium">Ingredient</th><th scope="col" className="px-4 py-2 text-right font-medium">Required</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.ingredients.map((ingredient) => (
                <tr key={`${ingredient.ingredientId}-${ingredient.family}`}>
                  <th scope="row" className="px-4 py-2.5 font-medium wrap-anywhere">{ingredient.name}</th>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">{formatQuantity(ingredient)}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
