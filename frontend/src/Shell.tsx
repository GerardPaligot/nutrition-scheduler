import {
  CalendarDays, ChefHat, BookOpen, House, Moon, PanelLeftClose, PanelLeftOpen, ShoppingBasket, Sun, Utensils, type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSession } from './data';
import { parseRoute, redirect, useHash, type Route } from './route';
import { CookBatch } from './screens/CookBatch';
import { Cooking } from './screens/Cooking';
import { Household } from './screens/Household';
import { Planner } from './screens/Planner';
import { RecipeEditor } from './screens/RecipeEditor';
import { RecipeImport } from './screens/RecipeImport';
import { RecipeDetail, RecipeLibrary } from './screens/Recipes';
import { Shopping } from './screens/Shopping';
import { readPreference, savePreference } from './storage';
import { chooseTheme, useTheme } from './theme';

interface Destination { path: string; label: string; icon: LucideIcon; screens: Route['screen'][] }

const groups: { label: string; destinations: Destination[] }[] = [
  {
    label: 'This week',
    destinations: [
      { path: 'planner', label: 'Planner', icon: CalendarDays, screens: ['planner'] },
      { path: 'cooking', label: 'Cooking', icon: ChefHat, screens: ['cooking', 'cook'] },
      { path: 'shopping', label: 'Shopping', icon: ShoppingBasket, screens: ['shopping'] },
    ],
  },
  {
    label: 'Library',
    destinations: [
      { path: 'recipes', label: 'Recipes', icon: BookOpen, screens: ['recipes', 'recipe', 'recipe-editor', 'recipe-import'] },
      { path: 'household', label: 'Household', icon: House, screens: ['household'] },
    ],
  },
];

const iconButton = 'inline-flex size-11 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink fine:size-9 [&_svg]:size-5';

export function Shell() {
  const { householdName } = useSession();
  const hash = useHash();
  const route = parseRoute(hash);
  const [collapsed, setCollapsed] = useState(() => readPreference('sidebar') === 'collapsed');

  useEffect(() => {
    if (route.screen === 'unknown') redirect('recipes');
  }, [route.screen]);
  // A link to a batch scrolls to that batch instead.
  const opensBatch = route.screen === 'cooking' && route.batch !== undefined;
  useEffect(() => {
    if (!opensBatch) window.scrollTo(0, 0);
  }, [route.screen, opensBatch]);

  function toggleSidebar() {
    savePreference('sidebar', collapsed ? 'open' : 'collapsed');
    setCollapsed(!collapsed);
  }

  return (
    <div className="min-h-dvh md:flex">
      <Navigation screen={route.screen} collapsed={collapsed} />
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 border-b border-line bg-side pt-[env(safe-area-inset-top)]">
          <div className="flex min-h-14 items-center gap-2 px-4 py-1 md:px-3">
            <button
              type="button" onClick={toggleSidebar} aria-expanded={!collapsed} aria-controls="navigation"
              aria-label="Sidebar" title={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'} className={`${iconButton} hidden! md:inline-flex!`}
            >
              {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
            </button>
            <h1 className="min-w-0 flex-1 text-base/snug font-semibold">{householdName}</h1>
            <ThemeSwitch />
          </div>
        </header>
        <main className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-4 px-4 pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:px-6 md:pt-6 md:pb-12">
          <Screen route={route} />
        </main>
      </div>
    </div>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.screen) {
    case 'planner': return <Planner week={route.week} />;
    case 'cooking': return <Cooking week={route.week} batch={route.batch} markCooked={route.markCooked} />;
    case 'cook': return <CookBatch key={route.id} id={route.id} />;
    case 'shopping': return <Shopping path={route.path} />;
    case 'recipes': return <RecipeLibrary />;
    case 'recipe': return <RecipeDetail key={route.id} id={route.id} />;
    case 'recipe-editor': return <RecipeEditor key={route.id ?? 'new'} id={route.id} />;
    case 'recipe-import': return <RecipeImport />;
    case 'household': return <Household />;
    // App takes a pairing link over, and the effect above leaves an unknown address.
    case 'pair':
    case 'unknown': return null;
  }
}

/** One list of links: a sidebar on a wide screen, and a bar at the bottom of a phone. */
function Navigation({ screen, collapsed }: { screen: Route['screen']; collapsed: boolean }) {
  return (
    <div
      id="navigation" data-collapsed={collapsed || undefined}
      className="group fixed inset-x-0 bottom-0 z-30 border-t border-line bg-side pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:bottom-auto md:h-dvh md:w-56 md:shrink-0 md:overflow-y-auto md:border-t-0 md:border-r md:pb-4 md:data-collapsed:w-15"
    >
      <p className="hidden min-h-14 items-center gap-2.5 px-4.5 text-sm font-semibold tracking-tight md:flex">
        <Utensils aria-hidden="true" className="size-5 text-accent" />
        <span className="group-data-collapsed:sr-only">Family meal planner</span>
      </p>
      <nav aria-label="Household navigation" className="flex md:block md:px-2.5">
        {groups.map((group) => (
          <div key={group.label} className="contents md:mt-3 md:block">
            <p aria-hidden="true" className="hidden px-2.5 pb-1 text-xs font-medium text-muted md:block md:group-data-collapsed:hidden">{group.label}</p>
            <ul className="contents md:grid md:gap-0.5">
              {group.destinations.map(({ path, label, icon: Icon, screens }) => {
                const current = screens.includes(screen);
                return (
                  <li key={path} className="min-w-0 flex-1">
                    <a
                      href={`#${path}`} aria-current={current ? 'page' : undefined} title={collapsed ? label : undefined}
                      className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium text-muted -outline-offset-2! hover:text-ink aria-[current=page]:text-accent md:min-h-11 md:flex-row md:justify-start md:gap-2.5 md:rounded-md md:px-2.5 md:text-sm md:hover:bg-raised md:aria-[current=page]:bg-selected md:aria-[current=page]:text-ink fine:min-h-9"
                    >
                      <Icon aria-hidden="true" className={`size-5 md:size-4.5 ${current ? 'text-accent' : ''}`} strokeWidth={current ? 2.25 : 1.75} />
                      <span className="md:group-data-collapsed:sr-only">{label}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );
}

function ThemeSwitch() {
  const next = useTheme() === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className={iconButton} aria-label={`Use the ${next} theme`} title={`Use the ${next} theme`} onClick={() => chooseTheme(next)}>
      {next === 'dark' ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
    </button>
  );
}
