import { Utensils } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Message } from '../components/ui';
import { api, errorMessage, type Session } from '../scripts/api';

export function Pairing({ pairingKey = '', message, onPaired }:
  { pairingKey?: string; message?: string; onPaired(session: Session): void }) {
  const [key, setKey] = useState(pairingKey);
  const [problem, setProblem] = useState(message);
  const [pending, setPending] = useState(false);

  async function pair(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setProblem(undefined);
    try {
      onPaired(await api<Session>('/pair', 'POST', { key }));
    } catch (error) {
      setProblem(errorMessage(error));
      setPending(false);
    }
  }

  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-start gap-5 px-4 py-8 md:content-center">
      <p className="flex items-center gap-2 text-sm font-semibold"><Utensils aria-hidden="true" className="size-5 text-accent" />Family meal planner</p>
      <section className="grid gap-4 rounded-lg border border-line bg-panel p-5">
        <h1 className="text-xl font-semibold tracking-tight">Pair this device</h1>
        <p className="text-muted">On the computer that manages the planner, open Household and choose Pair a device. You do this once per device.</p>
        <Message role="status">{problem}</Message>
        <form onSubmit={pair} className="grid gap-4">
          <label className="grid gap-1.5">
            <span className="field-label">Pairing key</span>
            <input
              name="key" className="field-box" placeholder="XXXXX-XXXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false}
              maxLength={20} required readOnly={pending} value={key} onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <Button type="submit" look="primary" disabled={pending}>Pair device</Button>
        </form>
      </section>
    </main>
  );
}
