import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Loaded } from '../components/Loaded';
import { Popup } from '../components/Popup';
import { Button, Empty, Status } from '../components/ui';
import { queries } from '../data';
import { eatenLabel, historyGroups, type RecipeUse } from '../scripts/history-model';
import { dayLabel } from '../scripts/planner-model';

const historyTitle = "What haven't we eaten lately?";

interface ListProps { onChoose(recipe: RecipeUse): void }

/** A button that offers the recipes of the household, starting with the one eaten longest ago. It saves nothing. */
export function RecipeHistoryButton({ disabled, onChoose }: ListProps & { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const choose = (recipe: RecipeUse) => { setOpen(false); onChoose(recipe); };
  return (
    <>
      <Button ref={opener} className="justify-self-start" disabled={disabled} onClick={() => setOpen(true)}>{historyTitle}</Button>
      <Popup open={open} title={historyTitle} pending={false} finalFocus={opener} onClose={() => setOpen(false)}>
        <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto p-5"><HistoryList onChoose={choose} /></div>
      </Popup>
    </>
  );
}

/** The popup mounts it at each opening, which loads the list again. */
function HistoryList({ onChoose }: ListProps) {
  const history = useQuery(queries.recipeHistory);
  return (
    <Loaded query={history}>{(data) => {
      const { planned, neverPlanned } = historyGroups(data);
      if (data.recipes.length === 0) return <Empty>No recipes yet. Add a recipe to the library first.</Empty>;
      return (
        <>
          {planned.length > 0 && <RecipeButtons recipes={planned} today={data.today} onChoose={onChoose} />}
          {neverPlanned.length > 0 && (
            <section aria-label="Never planned">
              <h3 className="text-sm font-semibold">Never planned</h3>
              <RecipeButtons recipes={neverPlanned} onChoose={onChoose} />
            </section>
          )}
        </>
      );
    }}</Loaded>
  );
}

function RecipeButtons({ recipes, today, onChoose }: ListProps & { recipes: RecipeUse[]; today?: string }) {
  return (
    <ul className="divide-y divide-line">
      {recipes.map((recipe) => (
        <li key={recipe.id}>
          <button
            type="button" onClick={() => onChoose(recipe)}
            className="grid min-h-11 w-full cursor-pointer content-center justify-items-start gap-1 rounded-md px-2 py-2 text-left text-sm wrap-anywhere hover:bg-raised"
          >
            <span className="font-medium">{recipe.name}</span>
            {today && <span className="text-muted">{recipe.lastEaten ? `Last eaten ${eatenLabel(recipe.lastEaten, today)}` : 'Not eaten yet'}</span>}
            {recipe.nextPlanned && <Status>Planned for {dayLabel(recipe.nextPlanned)}</Status>}
          </button>
        </li>
      ))}
    </ul>
  );
}
