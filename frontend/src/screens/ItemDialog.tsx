import { useQueryClient } from '@tanstack/react-query';
import { useRef, type RefObject } from 'react';
import { ConfirmButton } from '../components/ConfirmButton';
import { Choice, Form, TextInput } from '../components/fields';
import { Popup } from '../components/Popup';
import { Button, Message } from '../components/ui';
import { useSave } from '../data';
import { errorMessage, isOutdated } from '../scripts/api';
import { ingredientUnits, type IngredientUnit } from '../scripts/recipe-model';
import { itemForm, itemRequest, type AddedItem, type ItemForm, type ShoppingList } from '../scripts/shopping-model';
import { useDraft } from '../useDraft';
import { SectionInput } from './SectionDialog';

/** `opening` counts the times the dialog opened, so that each one starts with a new form. */
export interface OpenedItem { opening: number; item?: AddedItem }

export const addItemId = 'add-item';
export const editItemId = (id: number) => `edit-item-${id}`;

const units = ingredientUnits.map(([value, label]) => ({ value, label }));

export function ItemDialog({ open, opened, list, onClose }: {
  open: boolean; opened: OpenedItem; list: ShoppingList; onClose(): void;
}) {
  // Follow a refresh of the list. An item that another device removed keeps its last known version, and saving reports it.
  const listed = list.items.find((item) => item.id === opened.item?.id);
  const save = useSave<AddedItem | undefined>('shopping');
  const start = useRef<HTMLInputElement>(null);

  function close() {
    save.reset();
    onClose();
  }

  return (
    <Popup
      open={open} title={opened.item ? 'Edit item' : 'Add item'} pending={save.isPending} onClose={close}
      initialFocus={start} finalFocus={() => document.getElementById(listed ? editItemId(listed.id) : addItemId)}
    >
      <ItemFields key={opened.opening} {...{ open, list, save, start }} item={listed ?? opened.item} onClose={close} />
    </Popup>
  );
}

function ItemFields({ open, item, list, save, start, onClose }: {
  open: boolean; item?: AddedItem; list: ShoppingList; save: ReturnType<typeof useSave<AddedItem | undefined>>;
  start: RefObject<HTMLInputElement | null>; onClose(): void;
}) {
  const client = useQueryClient();
  const draft = useDraft(itemForm(item));
  const form = draft.value;
  const change = (patch: Partial<ItemForm>) => draft.change(() => patch);
  const pending = save.isPending;

  function write(method: 'POST' | 'PUT' | 'DELETE') {
    // The form still takes clicks while the dialog fades out, and a second one would add the item again.
    if (!open) return;
    const path = item ? `/shopping/items/${item.id}` : '/shopping/items';
    save.mutate(method === 'DELETE'
      ? { path: `${path}?version=${form.version}`, method }
      : { path, method, body: itemRequest(form, list) }, { onSuccess: onClose });
  }

  async function reload() {
    await client.invalidateQueries({ queryKey: ['shopping'] });
    onClose();
  }

  return (
    <Form pending={pending} onSave={() => write(item ? 'PUT' : 'POST')} className="flex min-h-0 flex-col">
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5">
        <TextInput
          ref={start} label="Item name" autoComplete="off" maxLength={120} required value={form.name}
          onChange={(event) => change({ name: event.target.value })}
        />
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-3">
          <TextInput
            label="Quantity (optional)" inputMode="decimal" autoComplete="off" maxLength={16} value={form.quantity}
            onChange={(event) => change({ quantity: event.target.value })}
          />
          <Choice label="Unit" options={units} value={form.unit} onChange={(unit) => change({ unit: unit as IngredientUnit })} />
        </div>
        <div className="grid gap-1">
          <SectionInput sections={list.sections} value={form.section} onChange={(section) => change({ section })} />
          <p className="text-sm text-muted">Leave it empty to let the application choose.</p>
        </div>
      </div>
      <div className="grid gap-3 border-t border-line px-5 py-3">
        <Message role="alert">{save.isError && errorMessage(save.error)}</Message>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={pending}>Save item</Button>
          <Button disabled={pending} onClick={onClose}>Cancel</Button>
          {isOutdated(save.error) && <Button disabled={pending} onClick={() => void reload()}>Reload list</Button>}
          {item && (
            <div className="ml-auto">
              <ConfirmButton action="Remove item" question={`Remove ${item.name} from this list?`} disabled={pending} onConfirm={() => write('DELETE')} />
            </div>
          )}
        </div>
      </div>
    </Form>
  );
}
