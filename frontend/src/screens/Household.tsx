import { useQuery } from '@tanstack/react-query';
import { MonitorSmartphone, Pencil, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmButton } from '../components/ConfirmButton';
import { Choice, Form, TextInput } from '../components/fields';
import { Loaded } from '../components/Loaded';
import { Button, Empty, Message, Panel, Status } from '../components/ui';
import { queries, useSave, useSession } from '../data';
import { errorMessage, type MemberRole, type PairedDevice, type PairingKey } from '../scripts/api';

export function Household() {
  const { managesDevices } = useSession();
  return <><Members />{managesDevices && <Devices />}</>;
}

const roles: { value: MemberRole; label: string }[] = [{ value: 'ADULT', label: 'Adult' }, { value: 'CHILD', label: 'Child' }];
const newMember: { id?: number; name: string; role: MemberRole } = { name: '', role: 'ADULT' };

function Members() {
  const members = useQuery(queries.members);
  const save = useSave('member');
  const [form, setForm] = useState(newMember);
  const name = useRef<HTMLInputElement>(null);

  function saveMember() {
    const { id, ...body } = form;
    save.mutate(id === undefined ? { path: '/members', method: 'POST', body } : { path: `/members/${id}`, method: 'PUT', body },
      { onSuccess: () => setForm(newMember) });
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
                onClick={() => { save.reset(); setForm(member); name.current?.focus(); }}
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
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
          <Choice label="Role" options={roles} value={form.role} onChange={(role) => setForm({ ...form, role: role as MemberRole })} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" look="primary" disabled={save.isPending}>{form.id === undefined ? 'Add member' : 'Save member'}</Button>
            {form.id !== undefined && <Button disabled={save.isPending} onClick={() => { save.reset(); setForm(newMember); }}>Cancel</Button>}
          </div>
        </div>
      </Form>
    </Panel>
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
