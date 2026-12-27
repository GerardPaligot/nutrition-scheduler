import { useState } from 'react';

/**
 * Form input on top of server data. An untouched form follows the server. The first edit copies the server value,
 * including its version, so a refresh can neither erase typing nor hide a conflict with a newer save.
 * A draft belongs to one scope, and is ignored in another one.
 */
export function useDraft<T extends object>(server: T, scope?: string) {
  const [draft, setDraft] = useState<{ scope?: string; value: T }>();
  const edited = draft !== undefined && draft.scope === scope;
  return {
    value: edited ? draft.value : server,
    edited,
    change(patch: (value: T) => Partial<T>) {
      setDraft((current) => {
        const value = current && current.scope === scope ? current.value : server;
        return { scope, value: { ...value, ...patch(value) } };
      });
    },
    reset() {
      setDraft(undefined);
    },
  };
}

export type Draft<T extends object> = ReturnType<typeof useDraft<T>>;
