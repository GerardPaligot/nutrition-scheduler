import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { ConfirmButton } from '../components/ConfirmButton';
import { Choice } from '../components/fields';
import { Popup } from '../components/Popup';
import { Button, Message } from '../components/ui';
import { useSave } from '../data';
import { errorMessage, isOutdated } from '../scripts/api';
import { arranged, dropIndex, entryRows, groupRows, moveRow, type ShoppingList } from '../scripts/shopping-model';

export const orderButtonId = 'order-list';

/** A change that the list does not show yet. */
interface Attempt {
  /** The version that the change replaces. A newer list drops the attempt. */
  version: number;
  /** The IDs of the rows after a move. */
  ids: string[];
  /** The change is saved, but the refresh after it failed. */
  notLoaded: boolean;
}

export function OrderDialog({ open, list, onClose }: { open: boolean; list: ShoppingList; onClose(): void }) {
  const save = useSave('shopping');
  // Here, because a saved change without a refreshed list must still show when the dialog opens again.
  const [attempt, setAttempt] = useState<Attempt>();

  function close() {
    save.reset();
    onClose();
  }

  return (
    <Popup
      open={open} title="Order the list" pending={save.isPending} onClose={close}
      finalFocus={() => document.getElementById(orderButtonId)}
    >
      <OrderRows {...{ open, list, save, attempt, setAttempt }} onClose={close} />
    </Popup>
  );
}

/** Near the top or the bottom of the rows, a drag scrolls them. */
const scrollEdge = 48;
const scrollStep = 8;
/** A press on the handle that moves less than this is not a drag. */
const dragStart = 4;

function OrderRows({ open, list, save, attempt, setAttempt, onClose }: {
  open: boolean; list: ShoppingList; save: ReturnType<typeof useSave>;
  attempt?: Attempt; setAttempt(attempt?: Attempt): void; onClose(): void;
}) {
  const client = useQueryClient();
  const [chosen, setChosen] = useState('');
  const [announced, setAnnounced] = useState('');
  /** `to` is where the row would land, once the pointer has moved. */
  const [drag, setDrag] = useState<{ id: string; to?: number }>();
  const pointer = useRef({ start: 0, y: 0 });
  const choice = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const rowList = useRef<HTMLOListElement>(null);

  const groups = groupRows(list);
  // A refresh can remove the chosen group from the list.
  const group = groups.some(({ id }) => id === chosen) ? chosen : '';
  const saved = group ? entryRows(list, group) : groups;
  const { version } = list.order;
  const current = attempt && version <= attempt.version ? attempt : undefined;
  const rows = current ? arranged(saved, current.ids) : saved;
  const pending = save.isPending;
  const notLoaded = !pending && current?.notLoaded === true;
  // Another change needs the new version, which is only in the refreshed list.
  const blocked = pending || notLoaded;
  if (drag && !rows.some(({ id }) => id === drag.id)) setDrag(undefined);

  /** Call when a change is saved. A failed refresh gives no error, but leaves the earlier version on screen. */
  function checkLoaded(ids: string[]) {
    const lists = client.getQueriesData<ShoppingList>({ queryKey: ['shopping'], type: 'active' });
    if (!lists.some(([, loaded]) => loaded && loaded.order.version > version)) setAttempt({ version, ids, notLoaded: true });
  }

  function move(from: number, to: number, button?: HTMLElement) {
    // The dialog still takes clicks while it fades out.
    if (!open || blocked || from === to) return;
    const row = rows[from];
    const next = moveRow(rows, from, to);
    const shown = next.map(({ sent }) => sent);
    const ids = next.map(({ id }) => id);
    flushSync(() => {
      setAttempt({ version, ids, notLoaded: false });
      setAnnounced('');
    });
    // The row moved in the page, and not every browser gives the focus to a clicked button.
    button?.focus();
    button?.closest('li')?.scrollIntoView({ block: 'nearest' });
    save.mutate(group
      ? { path: '/shopping/order/entries', method: 'PUT', body: { version, group, moved: row.sent, shown } }
      : { path: '/shopping/order/groups', method: 'PUT', body: { version, moved: row.sent, shown } }, {
      onSuccess: () => {
        checkLoaded(ids);
        setAnnounced(`${row.label}, position ${to + 1} of ${rows.length}`);
      },
      onError: () => flushSync(() => setAttempt(undefined)),
      onSettled: () => button?.focus(),
    });
  }

  function restoreDefault() {
    if (!open || blocked) return;
    setAnnounced('');
    save.mutate({ path: `/shopping/order?version=${version}`, method: 'DELETE' }, {
      onSuccess: () => {
        // Only the server knows the default order, so the rows wait for the list.
        checkLoaded([]);
        setAnnounced('The list is in the default order.');
      },
    });
  }

  async function reload() {
    try {
      await client.invalidateQueries({ queryKey: ['shopping'] }, { throwOnError: true });
    } catch {
      // The message and its button stay for another try.
      return;
    }
    save.reset();
    // The button goes away with the message.
    choice.current?.focus();
  }

  /** Undefined until the pointer has moved, so that a press alone moves nothing. */
  function landing(id: string) {
    const { start, y } = pointer.current;
    if (Math.abs(y - start) < dragStart) return undefined;
    const others = [...rowList.current!.children].filter((row) => (row as HTMLElement).dataset.row !== id);
    return dropIndex(others.map((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return (top + bottom) / 2;
    }), y);
  }

  const dragged = drag?.id;
  useEffect(() => {
    if (dragged === undefined) return;
    let frame = requestAnimationFrame(function follow() {
      const area = scroller.current;
      if (area) {
        const { top, bottom } = area.getBoundingClientRect();
        const { start, y } = pointer.current;
        if (Math.abs(y - start) >= dragStart) {
          if (y < top + scrollEdge) area.scrollTop -= scrollStep;
          else if (y > bottom - scrollEdge) area.scrollTop += scrollStep;
        }
        const to = landing(dragged);
        setDrag((current) => current && current.to !== to ? { ...current, to } : current);
      }
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragged]);

  function startDrag(event: PointerEvent<HTMLElement>, id: string) {
    if (blocked || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { start: event.clientY, y: event.clientY };
    setDrag({ id });
  }

  function drop(event: PointerEvent<HTMLElement>, index: number) {
    if (drag?.id !== rows[index].id || !event.isPrimary) return;
    pointer.current.y = event.clientY;
    const to = landing(drag.id);
    setDrag(undefined);
    if (to !== undefined) move(index, to);
  }

  const from = rows.findIndex(({ id }) => id === dragged);
  const landsAt = drag?.to === from ? undefined : drag?.to;
  const others = rows.filter(({ id }) => id !== dragged);

  return (
    <>
      <div className="border-b border-line px-5 py-4">
        <Choice
          label="What to order" triggerRef={choice} value={group}
          options={[{ value: '', label: 'Groups' }, ...groups.map(({ id, label }) => ({ value: id, label }))]}
          onChange={(next) => {
            if (pending) return;
            setChosen(next);
            setAnnounced('');
            save.reset();
          }}
        />
      </div>
      <div ref={scroller} className="min-h-0 overflow-y-auto">
        <ol ref={rowList} aria-label={group || 'Groups'} className="divide-y divide-line">
          {rows.map((row, index) => (
            <li key={row.id} data-row={row.id} className="relative flex items-center gap-2 py-1.5 pr-5 pl-2">
              {landsAt !== undefined && row.id === others[landsAt]?.id && <DropLine className="-top-px" />}
              {landsAt === others.length && row.id === others.at(-1)?.id && <DropLine className="bottom-0" />}
              <span
                aria-hidden="true"
                className={`flex size-11 shrink-0 cursor-grab touch-none items-center justify-center text-muted select-none ${row.id === dragged ? 'opacity-50' : ''}`}
                onPointerDown={(event) => startDrag(event, row.id)}
                onPointerMove={(event) => { if (event.isPrimary) pointer.current.y = event.clientY; }}
                onPointerUp={(event) => drop(event, index)}
                onPointerCancel={() => setDrag(undefined)}
                onLostPointerCapture={() => setDrag(undefined)}
              ><GripVertical className="size-5" /></span>
              <span className={`min-w-0 flex-1 wrap-anywhere ${row.id === dragged ? 'opacity-50' : ''}`}>{row.label}</span>
              <Button
                aria-label={`Move ${row.label} up`} className="min-h-11! min-w-11 px-0!" disabled={blocked || index === 0}
                onClick={(event) => move(index, index - 1, event.currentTarget)}
              ><ArrowUp aria-hidden="true" /></Button>
              <Button
                aria-label={`Move ${row.label} down`} className="min-h-11! min-w-11 px-0!" disabled={blocked || index === rows.length - 1}
                onClick={(event) => move(index, index + 1, event.currentTarget)}
              ><ArrowDown aria-hidden="true" /></Button>
            </li>
          ))}
        </ol>
      </div>
      <p role="status" className="sr-only">{announced}</p>
      <div className="grid gap-3 border-t border-line px-5 py-3">
        <Message role="alert">{notLoaded ? 'The order is saved, but the list could not be reloaded.' : save.isError && errorMessage(save.error)}</Message>
        <div className="flex flex-wrap justify-between gap-2">
          <ConfirmButton
            action="Default order" question="Return to the default order?" disabled={blocked} onConfirm={restoreDefault}
            detail="This removes the order of the groups and of the items in all lists, for the whole household."
          />
          <div className="flex flex-wrap gap-2">
            {(notLoaded || isOutdated(save.error)) && <Button disabled={pending} onClick={() => void reload()}>Reload list</Button>}
            <Button look="primary" disabled={pending} onClick={onClose}>Done</Button>
          </div>
        </div>
      </div>
    </>
  );
}

function DropLine({ className }: { className: string }) {
  return <span aria-hidden="true" className={`pointer-events-none absolute inset-x-0 h-0.5 bg-accent ${className}`} />;
}
