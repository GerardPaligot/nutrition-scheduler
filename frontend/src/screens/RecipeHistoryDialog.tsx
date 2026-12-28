import { useQuery } from '@tanstack/react-query';
import type { RefObject } from 'react';
import { Loaded } from '../components/Loaded';
import { Popup } from '../components/Popup';
import { Empty, Status } from '../components/ui';
import { queries } from '../data';
import { eatenLabel, historyGroups, type RecipeUse } from '../scripts/history-model';
import { dayLabel } from '../scripts/planner-model';

export const historyTitle = "What haven't we eaten lately?";

interface ListProps { onChoose(recipe: number): void }

/** Offers the recipes of the household, starting with the one eaten longest ago. It saves nothing. */
export function RecipeHistoryDialog({ open, opener, onClose, onChoose }:
  ListProps & { open: boolean; opener: RefObject<HTMLButtonElement | null>; onClose(): void }) {
  return (
    <Popup open={open} title={historyTitle} pending={false} finalFocus={opener} onClose={onClose}>
      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto p-5"><HistoryList onChoose={onChoose} /></div>
    </Popup>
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
      {recipes.map(({ id, name, lastEaten, nextPlanned }) => (
        <li key={id}>
          <button
            type="button" onClick={() => onChoose(id)}
            className="grid min-h-11 w-full cursor-pointer content-center justify-items-start gap-1 rounded-md px-2 py-2 text-left text-sm wrap-anywhere hover:bg-raised"
          >
            <span className="font-medium">{name}</span>
            {today && <span className="text-muted">{lastEaten ? `Last eaten ${eatenLabel(lastEaten, today)}` : 'Not eaten yet'}</span>}
            {nextPlanned && <Status>Planned for {dayLabel(nextPlanned)}</Status>}
          </button>
        </li>
      ))}
    </ul>
  );
}
