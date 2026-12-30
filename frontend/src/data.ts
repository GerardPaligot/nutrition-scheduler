import {
  MutationCache, QueryCache, QueryClient, queryOptions, useMutation, useQueryClient,
} from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { api, ApiError, type HouseholdMember, type HouseholdSettings, type PairedDevice, type Session } from './scripts/api';
import type { Batch, CookingWeek } from './scripts/batch-model';
import type { CookingGuide } from './scripts/cooking-model';
import type { CopyPreview } from './scripts/copy-model';
import type { RecipeHistory } from './scripts/history-model';
import { weekDates, type PlannedWeek } from './scripts/planner-model';
import type { Recipe, RecipeSummary } from './scripts/recipe-model';
import { shoppingEndpoint, type ShoppingList } from './scripts/shopping-model';

/** Holds all the household data of one paired session. Drop it with the session. */
export function createHouseholdClient(onUnpaired: (message: string) => void) {
  const onError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) onUnpaired(error.message);
  };
  return new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    // `always` makes a request fail without a network. By default it would wait without a message.
    defaultOptions: { queries: { retry: false, networkMode: 'always', refetchOnReconnect: true }, mutations: { networkMode: 'always' } },
  });
}

/** The date of the address, never a calculated start. Another first day of the week then updates the answer under the same key. */
const weekKey = (date?: string) => date || 'current';
/** Another date of the week on screen keeps that week until the server answers. */
const sameWeek = (date?: string) => <Week extends { weekStart: string }>(shown?: Week) =>
  shown && date && weekDates(shown.weekStart).includes(date) ? shown : undefined;
const weekPath = (path: string, date?: string) => date ? `${path}?week=${encodeURIComponent(date)}` : path;

export const queries = {
  planner: (date?: string) => queryOptions({
    queryKey: ['planner', weekKey(date)],
    queryFn: () => api<PlannedWeek>(weekPath('/planner', date)),
    placeholderData: sameWeek(date),
  }),
  // An earlier preview has old versions, so it must not show again before the server answers.
  copyPreview: (from: string, to: string) => queryOptions({
    queryKey: ['copy-preview', from, to], queryFn: () => api<CopyPreview>(`/planner/copy?from=${from}&to=${to}`), gcTime: 0,
  }),
  // An earlier list has old dates. It must not show again after a meal was saved.
  recipeHistory: queryOptions({ queryKey: ['recipe-history'], queryFn: () => api<RecipeHistory>('/planner/recipes'), gcTime: 0 }),
  cooking: (date?: string) => queryOptions({
    queryKey: ['cooking', weekKey(date)],
    queryFn: () => api<CookingWeek>(weekPath('/batches', date)),
    placeholderData: sameWeek(date),
  }),
  batch: (id: string) => queryOptions({
    queryKey: ['batch', id], queryFn: () => api<Batch>(`/batches/${encodeURIComponent(id)}`), gcTime: 0,
  }),
  // Back from the form that marks the batch cooked must not show the guide again before the server answers.
  cookingGuide: (id: string) => queryOptions({
    queryKey: ['cooking-guide', id], queryFn: () => api<CookingGuide>(`/batches/${id}/cooking`), gcTime: 0,
  }),
  batches: queryOptions({ queryKey: ['batches'], queryFn: () => api<Batch[]>('/batches/options') }),
  shopping: (path: string) => queryOptions({
    queryKey: ['shopping', path], queryFn: () => api<ShoppingList>(shoppingEndpoint(path)),
  }),
  recipes: queryOptions({ queryKey: ['recipes'], queryFn: () => api<RecipeSummary[]>('/recipes') }),
  recipe: (id: string) => queryOptions({ queryKey: ['recipe', id], queryFn: () => api<Recipe>(`/recipes/${id}`) }),
  ingredients: queryOptions({ queryKey: ['ingredients'], queryFn: () => api<string[]>('/ingredients') }),
  members: queryOptions({ queryKey: ['members'], queryFn: () => api<HouseholdMember[]>('/members') }),
  settings: queryOptions({ queryKey: ['settings'], queryFn: () => api<HouseholdSettings>('/household/settings') }),
  devices: queryOptions({ queryKey: ['devices'], queryFn: () => api<PairedDevice[]>('/devices') }),
};

const SessionContext = createContext<Session | undefined>(undefined);
export const SessionProvider = SessionContext.Provider;

export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('This component needs a paired session.');
  return session;
}

interface Write { path: string; method: 'POST' | 'PUT' | 'DELETE'; body?: unknown }

/**
 * The queries that a change can affect on the screen that makes it. The other screens need no entry, because a query
 * always refreshes when its screen opens.
 */
const affected = {
  member: ['members'],
  device: ['devices'],
  settings: ['settings'],
  recipe: ['recipe'],
  meal: ['planner', 'cooking'],
  batch: ['cooking'],
  shopping: ['shopping'],
};

/**
 * Sends a change, then refreshes what it affects on screen.
 * `isPending` lasts until the refresh ends. Pass what to do next to `mutate`: it does not run once the user has left the screen.
 * With `onSaved`, which puts the answer on screen, `isPending` ends before the refresh. A later save cancels a refresh that has not ended.
 */
export function useSave<Saved = void>(change: keyof typeof affected, onSaved?: (saved: Saved, client: QueryClient) => void) {
  const { csrfToken } = useSession();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method, body }: Write) => api<Saved>(path, method, body, csrfToken),
    onSuccess: (saved) => {
      onSaved?.(saved, client);
      const refresh = client.invalidateQueries({ predicate: ({ queryKey }) => affected[change].includes(String(queryKey[0])) });
      return onSaved ? undefined : refresh;
    },
  });
}
