import { useQueryClient } from '@tanstack/react-query';
import { useRef, type Ref, type RefObject } from 'react';
import { Form, TextInput } from '../components/fields';
import { Popup } from '../components/Popup';
import { Button, Message } from '../components/ui';
import { useSave } from '../data';
import { errorMessage, isOutdated } from '../scripts/api';
import { sectionRequest, type ShoppingLine, type ShoppingList } from '../scripts/shopping-model';
import { useDraft } from '../useDraft';

/** `opening` counts the times the dialog opened, so that each one starts with a new form. */
export interface OpenedSection { opening: number; line: ShoppingLine }

/** Two lines can have the same ingredient, so the ID also has the measurement family. */
export const sectionButtonId = ({ ingredientId, family }: ShoppingLine) => `section-${ingredientId}-${family}`;

export function SectionDialog({ open, opened, list, onClose }: {
  open: boolean; opened: OpenedSection; list: ShoppingList; onClose(): void;
}) {
  // Follow a refresh of the list. An ingredient that left the list keeps its last known section.
  const line = list.ingredients.find(({ ingredientId }) => ingredientId === opened.line.ingredientId) ?? opened.line;
  const save = useSave<{ section: string | null }>('shopping');
  const start = useRef<HTMLInputElement>(null);

  function close() {
    save.reset();
    onClose();
  }

  return (
    <Popup
      open={open} title="Store section" pending={save.isPending} onClose={close}
      // The row can be in another group now, so its button is a new element.
      initialFocus={start} finalFocus={() => document.getElementById(sectionButtonId(opened.line))}
    >
      <SectionForm key={opened.opening} {...{ open, line, save, start }} sections={list.sections} onClose={close} />
    </Popup>
  );
}

function SectionForm({ open, line, sections, save, start, onClose }: {
  open: boolean; line: ShoppingLine; sections: string[]; save: ReturnType<typeof useSave<{ section: string | null }>>;
  start: RefObject<HTMLInputElement | null>; onClose(): void;
}) {
  const client = useQueryClient();
  const draft = useDraft({ section: line.section ?? '', previous: line.section });
  const pending = save.isPending;

  function write() {
    // The form still takes clicks while the dialog fades out.
    if (!open) return;
    if (!draft.edited) return onClose();
    const { section, previous } = draft.value;
    save.mutate({ path: `/ingredients/${line.ingredientId}/section`, method: 'PUT', body: { ...sectionRequest(section), previous } }, { onSuccess: onClose });
  }

  async function reload() {
    await client.invalidateQueries({ queryKey: ['shopping'] });
    onClose();
  }

  return (
    <Form pending={pending} onSave={write} className="flex min-h-0 flex-col">
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5">
        <div>
          <p className="font-medium wrap-anywhere">{line.name}</p>
          <p className="text-sm text-muted">
            {line.section === null
              ? `The application chose ${line.group}. If you choose a section, every list uses it.`
              : 'Every list uses this section. Leave it empty to let the application choose.'}
          </p>
        </div>
        <SectionInput ref={start} sections={sections} value={draft.value.section} onChange={(section) => draft.change(() => ({ section }))} />
      </div>
      <div className="grid gap-3 border-t border-line px-5 py-3">
        <Message role="alert">{save.isError && errorMessage(save.error)}</Message>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={pending}>Save section</Button>
          <Button disabled={pending} onClick={onClose}>Cancel</Button>
          {isOutdated(save.error) && <Button disabled={pending} onClick={() => void reload()}>Reload list</Button>}
        </div>
      </div>
    </Form>
  );
}

export function SectionInput({ ref, sections, value, onChange }: {
  ref?: Ref<HTMLInputElement>; sections: string[]; value: string; onChange(value: string): void;
}) {
  return (
    <>
      <TextInput
        ref={ref} label="Section" list="section-options" autoComplete="off" maxLength={120} value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id="section-options">{sections.map((name) => <option key={name} value={name} />)}</datalist>
    </>
  );
}
