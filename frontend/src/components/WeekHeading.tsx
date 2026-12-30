import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { addDays, weekLabel, weekStartOf } from '../scripts/planner-model';
import { LinkButton } from './ui';

/**
 * The start of the week on screen. While the server has not answered for a date, it follows the last week that it returned,
 * and it is undefined when there is none.
 */
export function useWeekStart(date?: string, loaded?: string) {
  const [known, setKnown] = useState(loaded);
  if (loaded && loaded !== known) setKnown(loaded);
  return loaded ?? (date && known ? weekStartOf(date, known) : undefined);
}

/** `start` is undefined until the server says which week a date is in. */
export function WeekHeading({ id, title, navigation, start, route, home }:
  { id: string; title: string; navigation: string; start?: string; route(date: string): string; home: string }) {
  const previous = start && addDays(start, -7);
  const next = start && addDays(start, 7);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div>
        <h2 id={id} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">{title}</h2>
        <p role="status" className="min-h-6 text-muted">{start && weekLabel(start)}</p>
      </div>
      <nav aria-label={navigation} className="flex gap-2 max-sm:w-full">
        {previous && hasFourDigitYear(previous) && (
          <LinkButton aria-label="Previous week" className="max-sm:order-1 max-sm:px-3" href={`#${route(previous)}`}>
            <ChevronLeft aria-hidden="true" /><span className="max-sm:hidden">Previous week</span>
          </LinkButton>
        )}
        <LinkButton className="max-sm:order-2 max-sm:flex-1" href={`#${home}`}>This week</LinkButton>
        {next && hasFourDigitYear(next) && (
          <LinkButton aria-label="Next week" className="max-sm:order-3 max-sm:px-3" href={`#${route(next)}`}>
            <span className="max-sm:hidden">Next week</span><ChevronRight aria-hidden="true" />
          </LinkButton>
        )}
      </nav>
    </div>
  );
}

function hasFourDigitYear(date: string) {
  return /^(?!0000)[0-9]{4}-/.test(date);
}
