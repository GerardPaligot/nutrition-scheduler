import { useQuery } from '@tanstack/react-query';
import { MonitorSmartphone, Pencil, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmButton } from '../components/ConfirmButton';
import { Choice, Form, TextInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, Message, Panel, Status } from '../components/ui';
import { queries, useSave, useSession } from '../data';
import { errorMessage, isOutdated, type HouseholdMember, type HouseholdSettings, type MemberRole, type PairedDevice, type PairingKey, type Weekday } from '../scripts/api';
import { useDraft } from '../useDraft';

export function Household() {
  const { managesDevices } = useSession();
  return <><Members /><Week />{managesDevices && <Devices />}</>;
}

const roles: { value: MemberRole; label: string }[] = [{ value: 'ADULT', label: 'Adult' }, { value: 'CHILD', label: 'Child' }];
const newMember: { name: string; role: MemberRole } = { name: '', role: 'ADULT' };

function Members() {
  const members = useQuery(queries.members);
  const save = useSave('member');
  const [edited, setEdited] = useState<HouseholdMember>();
  // Follow a refresh of the list, so that an untouched form shows what another device saved.
  const member = members.data?.find(({ id }) => id === edited?.id) ?? edited;
  const { name: savedName, role: savedRole } = member ?? newMember;
  const draft = useDraft({ name: savedName, role: savedRole, previous: { name: savedName, role: savedRole } });
  const form = draft.value;
  const name = useRef<HTMLInputElement>(null);

  /** Starts with the saved values of a member, or with an empty form. */
  function startForm(next?: HouseholdMember) {
    setEdited(next);
    draft.reset();
    save.reset();
  }

  function saveMember() {
    const { previous, ...body } = form;
    save.mutate(member ? { path: `/members/${member.id}`, method: 'PUT', body: { ...body, previous } } : { path: '/members', method: 'POST', body },
      { onSuccess: () => startForm() });
  }

  async function reload() {
    if (!(await members.refetch()).isSuccess) return;
    draft.reset();
    save.reset();
    name.current?.focus();
  }

  return (
    <Panel title="Household members">
      <Loaded query={members}>{(list) => list.length === 0 ? <Empty>Add the people you plan meals for.</Empty> : (
        <ul className="divide-y divide-line">
          {list.map((member) => (
            <li key={member.id} className="flex items-center gap-3 px-4 py-1.5">
              <span className="min-w-0 flex-1 wrap-anywhere">{member.name}</span>
              <span className="text-sm text-muted">{member.role === 'ADULT' ? 'Adult' : 'Child'}</span>
              <Button
                aria-label={`Edit ${member.name}`} disabled={save.isPending}
                onClick={() => { startForm(member); name.current?.focus(); }}
              ><Pencil aria-hidden="true" />Edit</Button>
            </li>
          ))}
        </ul>
      )}</Loaded>
      <Form pending={save.isPending} onSave={saveMember} className="grid gap-3 border-t border-line p-4">
        <Message role="status">{save.isError && errorMessage(save.error)}</Message>
        <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(8rem,1fr)_auto]">
          <TextInput
            label="Name" name="name" ref={name} maxLength={120} required value={form.name}
            onChange={(event) => draft.change(() => ({ name: event.target.value }))}
          />
          <Choice label="Role" options={roles} value={form.role} onChange={(role) => draft.change(() => ({ role: role as MemberRole }))} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" look="primary" disabled={save.isPending}>{member ? 'Save member' : 'Add member'}</Button>
            {member && <Button disabled={save.isPending} onClick={() => startForm()}>Cancel</Button>}
            {member && isOutdated(save.error) && <Button disabled={save.isPending} onClick={() => void reload()}>Reload member</Button>}
          </div>
        </div>
      </Form>
    </Panel>
  );
}

const weekdays: { value: Weekday; label: string }[] = [
  { value: 'MONDAY', label: 'Monday' }, { value: 'TUESDAY', label: 'Tuesday' }, { value: 'WEDNESDAY', label: 'Wednesday' },
  { value: 'THURSDAY', label: 'Thursday' }, { value: 'FRIDAY', label: 'Friday' }, { value: 'SATURDAY', label: 'Saturday' },
  { value: 'SUNDAY', label: 'Sunday' },
];

function Week() {
  const settings = useQuery(queries.settings);
  return (
    <Panel title="Week">
      <Loaded query={settings}>{(saved) => (
        <WeekForm saved={saved} onReload={async () => (await settings.refetch()).isSuccess} />
      )}</Loaded>
    </Panel>
  );
}

/** `onReload` says whether the latest setting was loaded. */
function WeekForm({ saved: { weekStartsOn }, onReload }: { saved: HouseholdSettings; onReload(): Promise<boolean> }) {
  const draft = useDraft({ weekStartsOn, previous: weekStartsOn });
  const choice = useRef<HTMLButtonElement>(null);
  const save = useSave<HouseholdSettings>('settings', (saved, client) => {
    client.setQueryData(queries.settings.queryKey, saved);
    // The other screens must not show an earlier week again before the server answers.
    client.removeQueries({ predicate: ({ queryKey }) => ['planner', 'cooking', 'shopping'].includes(String(queryKey[0])) });
  });

  async function reload() {
    if (!await onReload()) return;
    draft.reset();
    save.reset();
    choice.current?.focus();
  }

  return (
    <Form
      pending={save.isPending} className="grid gap-3 p-4"
      onSave={() => save.mutate({ path: '/household/settings', method: 'PUT', body: draft.value }, { onSuccess: draft.reset })}
    >
      <Message role="status">{save.isError && errorMessage(save.error)}</Message>
      <div className="grid items-end gap-3 sm:grid-cols-[14rem_auto] sm:justify-start">
        <Choice
          label="Week starts on" options={weekdays} value={draft.value.weekStartsOn} triggerRef={choice}
          onChange={(day) => draft.change(() => ({ weekStartsOn: day as Weekday }))}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={save.isPending}>Save setting</Button>
          {isOutdated(save.error) && <Button disabled={save.isPending} onClick={() => void reload()}>Reload setting</Button>}
        </div>
      </div>
      <p className="text-sm text-muted">
        This applies to all devices and moves no meal or batch. The shopping list of this week then covers other dates, so it is a
        different list, without the ticks, added items, and amounts at home of the earlier one. To open the earlier list, choose its dates.
      </p>
    </Form>
  );
}

function deviceLabel(device: PairedDevice) {
  const date = new Date(device.pairedAt * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  return `${device.name}, paired ${date}`;
}

function Devices() {
  const devices = useQuery(queries.devices);
  const offer = useSave<PairingKey>('device');
  const remove = useSave('device');
  const add = useRef<HTMLButtonElement>(null);
  const problem = offer.error ?? remove.error;

  return (
    <Panel
      title="Devices"
      actions={(
        <Button ref={add} disabled={offer.isPending} onClick={() => offer.mutate({ path: '/devices/key', method: 'POST' })}>
          <MonitorSmartphone aria-hidden="true" />Pair a device
        </Button>
      )}
    >
      {(problem || offer.data) && (
        <div className="grid gap-3 border-b border-line p-4">
          <Message role="status">{problem && errorMessage(problem)}</Message>
          {offer.data && (
            <p role="status" className="rounded-md bg-good-soft p-3">
              Open the planner on the other device and enter{' '}
              <strong id="pairing-key" className="font-mono text-lg whitespace-nowrap">{offer.data.key}</strong>. The key works once, until{' '}
              {new Date(offer.data.expiresAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            </p>
          )}
        </div>
      )}
      <Loaded query={devices}>{(list) => (
        <ul className="divide-y divide-line">
          {list.map((device) => (
            <li key={device.id} className="flex min-h-14 items-center gap-3 px-4 py-1.5">
              <span className="min-w-0 flex-1 wrap-anywhere">{deviceLabel(device)}</span>
              {device.current ? <Status tone="good">This device</Status> : (
                <ConfirmButton
                  action="Remove device" label={`Remove ${deviceLabel(device)}`} question={`Remove ${deviceLabel(device)}?`}
                  detail="It will need a new key to open the planner." disabled={remove.isPending}
                  onConfirm={() => remove.mutate({ path: `/devices/${device.id}`, method: 'DELETE' }, { onSuccess: () => add.current?.focus() })}
                ><Trash2 aria-hidden="true" />Remove</ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      )}</Loaded>
      <p className="border-t border-line px-4 py-3 text-sm text-muted">Remove a device that you no longer use or have lost.</p>
    </Panel>
  );
}
