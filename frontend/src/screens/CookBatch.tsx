import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, MonitorOff } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, LinkButton, Panel } from '../components/ui';
import { queries } from '../data';
import { navigate } from '../route';
import { cookingRoute, markCookedRoute, portionLabel } from '../scripts/batch-model';
import { readProgress, storeProgress, toggle, type CookingGuide, type Progress } from '../scripts/cooking-model';
import { formatQuantity } from '../scripts/recipe-model';
import { readPreference, savePreference } from '../storage';
import { useWakeLock } from '../useWakeLock';

export function CookBatch({ id }: { id: string }) {
  const guide = useQuery(queries.cookingGuide(id));
  const back = guide.data ? cookingRoute(guide.data.cookDate, guide.data.batchId) : 'cooking';
  return (
    <>
      <a href={`#${back}`} className="text-link inline-flex min-h-11 items-center gap-1.5 justify-self-start fine:min-h-0"><ArrowLeft aria-hidden="true" className="size-4" />Back to cooking schedule</a>
      <Loaded query={guide}>{(data) => <Guide guide={data} />}</Loaded>
    </>
  );
}

function Guide({ guide }: { guide: CookingGuide }) {
  const { batchId, name, cookDate, portions, basePortions, ingredients, steps } = guide;
  const key = `cook-${batchId}`;
  // Holds what is stored, so that the ticks also work when the browser blocks the storage.
  const [stored, setStored] = useState(() => readPreference(key));
  const progress = readProgress(stored, guide);
  const { current } = progress;
  const canTurnOff = useWakeLock();
  const currentStep = useRef<HTMLLIElement>(null);
  const scrolledTo = useRef(0);

  useEffect(() => {
    // Another tab can show the same batch. Follow its ticks, so that the next change here does not erase them.
    function follow(event: StorageEvent) {
      if (event.key === key) setStored(event.newValue);
    }
    window.addEventListener('storage', follow);
    return () => window.removeEventListener('storage', follow);
  }, [key]);

  useLayoutEffect(() => {
    // The first step needs no scroll when the screen opens.
    if (scrolledTo.current === current) return;
    scrolledTo.current = current;
    currentStep.current?.scrollIntoView({ block: 'start' });
  }, [current]);

  function change(patch: Partial<Progress>) {
    const next = storeProgress(guide, { ...progress, ...patch });
    setStored(next);
    savePreference(key, next);
  }

  const markCooked = markCookedRoute(cookDate, batchId);
  const last = steps.length - 1;
  const [action, act] = current < last ? ['Next step', () => change({ current: current + 1 })] as const
    : progress.steps.includes(last) ? ['Mark cooked', () => navigate(markCooked)] as const
    : ['Finish last step', () => change({ steps: [...progress.steps, last] })] as const;

  return (
    // Not a grid: a sticky child of a grid cannot leave its own row.
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">{name}</h2>
        <p className="text-xl text-muted">{portionLabel(portions)}</p>
      </div>
      {canTurnOff && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-warn-soft px-3 py-2 text-base text-warn">
          <MonitorOff aria-hidden="true" className="mt-0.5 size-5" />
          The screen may turn off while you cook. To prevent this, set a longer screen timeout in the settings of this device.
        </p>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Panel title="Ingredients" className="lg:sticky lg:top-[calc(4.5rem+env(safe-area-inset-top))] lg:max-h-[calc(100dvh-11rem)] lg:self-start lg:overflow-y-auto">
          <ul className="divide-y divide-line px-4">
            {ingredients.map((line, index) => {
              const ticked = progress.ingredients.includes(index);
              return (
                <li key={index} className={ticked ? 'text-muted line-through' : undefined}>
                  <CheckInput
                    large label={`${formatQuantity(line)} ${line.name}`} checked={ticked}
                    onChange={() => change({ ingredients: toggle(progress.ingredients, index) })}
                  />
                </li>
              );
            })}
          </ul>
        </Panel>
        <Panel title="Preparation">
          {steps.length === 0 ? (
            <div className="grid justify-items-start gap-4 p-4">
              <p className="text-xl">This recipe has no preparation steps.</p>
              <LinkButton look="primary" href={`#${markCooked}`} className="min-h-14! text-base!">Mark cooked</LinkButton>
            </div>
          ) : (
            <>
              {portions !== basePortions && (
                <p className="border-b border-line px-4 py-3 text-base text-muted">
                  Amounts written inside the steps are for {portionLabel(basePortions)}. They are not adjusted to this batch.
                </p>
              )}
              <ol className="divide-y divide-line">
                {steps.map((step, index) => (
                  <li
                    key={index} ref={index === current ? currentStep : undefined} aria-current={index === current ? 'step' : undefined}
                    className="border-l-6 border-l-transparent px-4 pt-1 pb-5 text-muted aria-[current=step]:border-l-accent aria-[current=step]:bg-selected aria-[current=step]:text-ink"
                  >
                    <CheckInput
                      large label={`Step ${index + 1}`} checked={progress.steps.includes(index)}
                      onChange={() => change({ steps: toggle(progress.steps, index) })}
                    />
                    <p className="text-3xl/snug whitespace-pre-wrap wrap-anywhere">{step}</p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </Panel>
      </div>
      {steps.length > 0 && (
        // Above the navigation on a phone. The negative margins cover the padding of the page.
        <div className="sticky bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))] z-10 -mx-4 -mb-8 grid grid-cols-2 items-center gap-2 border-t border-line bg-side px-4 py-2 min-[32rem]:grid-cols-[1fr_auto_1fr] md:bottom-0 md:-mx-6 md:-mb-12 md:gap-4 md:px-6 md:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <Button className="min-h-14! px-2! text-base!" disabled={current === 0} onClick={() => change({ current: current - 1 })}>
            <ArrowLeft aria-hidden="true" />Previous step
          </Button>
          <p role="status" className="order-first col-span-2 text-center text-base font-medium tabular-nums min-[32rem]:order-none min-[32rem]:col-span-1">
            Step {current + 1} of {steps.length}
          </p>
          {/* One element for each action, so that the keyboard focus stays on it. */}
          <Button look="primary" className="min-h-14! px-2! text-base!" onClick={act}>
            {action}{current < last ? <ArrowRight aria-hidden="true" /> : <Check aria-hidden="true" />}
          </Button>
        </div>
      )}
    </div>
  );
}
