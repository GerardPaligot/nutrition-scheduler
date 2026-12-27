import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Link, Pencil, Plus } from 'lucide-react';
import { Loaded } from '../components/Loaded';
import { Empty, LinkButton, Panel } from '../components/ui';
import { queries } from '../data';
import { portionLabel } from '../scripts/batch-model';
import { formatQuantity } from '../scripts/recipe-model';

export function RecipeLibrary() {
  const recipes = useQuery(queries.recipes);
  return (
    <Panel
      title="Recipe library"
      actions={(
        <div className="flex flex-wrap gap-2">
          <LinkButton href="#recipes/import"><Link aria-hidden="true" />Import from a link</LinkButton>
          <LinkButton look="primary" href="#recipes/new"><Plus aria-hidden="true" />Add recipe</LinkButton>
        </div>
      )}
    >
      <Loaded query={recipes}>{(list) => list.length === 0 ? <Empty>Add a recipe to use it in your meal plan.</Empty> : (
        <ul className="divide-y divide-line">
          {list.map((recipe) => (
            <li key={recipe.id} className="relative flex min-h-11 items-center gap-3 px-4 py-2 hover:bg-raised">
              {/* The link covers the row, so that the whole row is a target. */}
              <a href={`#recipes/${recipe.id}`} className="min-w-0 flex-1 font-medium wrap-anywhere after:absolute after:inset-0">{recipe.name}</a>
              <span className="shrink-0 text-sm text-muted tabular-nums">{portionLabel(recipe.basePortions)}</span>
            </li>
          ))}
        </ul>
      )}</Loaded>
    </Panel>
  );
}

export function RecipeDetail({ id }: { id: string }) {
  const recipe = useQuery(queries.recipe(id));
  return (
    <>
      <a href="#recipes" className="text-link inline-flex min-h-11 items-center gap-1.5 justify-self-start fine:min-h-0"><ArrowLeft aria-hidden="true" className="size-4" />Back to recipes</a>
      <Loaded query={recipe}>{({ name, basePortions, ingredients, steps }) => (
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
            <div className="min-w-0">
              <h2 className="text-xl font-semibold tracking-tight">{name}</h2>
              <p id="recipe-yield" className="text-muted">{portionLabel(basePortions)}</p>
            </div>
            <LinkButton href={`#recipes/${id}/edit`}><Pencil aria-hidden="true" />Edit recipe</LinkButton>
          </div>
          <div className="grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="p-4">
              <h3 className="font-semibold">Ingredients</h3>
              <ul id="recipe-ingredients" className="mt-2 divide-y divide-line">
                {ingredients.map((line, index) => (
                  <li key={index} className="flex items-baseline gap-3 py-2 wrap-anywhere">
                    <span className="w-20 shrink-0 text-muted tabular-nums">{formatQuantity(line)}</span>{line.name}
                  </li>
                ))}
              </ul>
            </div>
            {steps.length > 0 && (
              <div className="border-t border-line p-4 md:border-t-0 md:border-l">
                <h3 className="font-semibold">Preparation</h3>
                <ol id="recipe-steps" className="mt-2 grid list-decimal gap-3 pl-6 marker:text-muted">
                  {steps.map((step, index) => <li key={index} className="pl-1 whitespace-pre-wrap wrap-anywhere">{step}</li>)}
                </ol>
              </div>
            )}
          </div>
        </Panel>
      )}</Loaded>
    </>
  );
}
