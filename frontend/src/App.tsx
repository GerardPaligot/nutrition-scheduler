import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Fault, Loading } from './components/ui';
import { createHouseholdClient, SessionProvider } from './data';
import { takePairingKey } from './route';
import { api, ApiError, errorMessage, type Session } from './scripts/api';
import { Pairing } from './screens/Pairing';
import { Shell } from './Shell';

type Access =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'unpaired'; pairingKey?: string; message?: string }
  | { status: 'paired'; session: Session; client: QueryClient };

export function App({ pairingKey }: { pairingKey?: string }) {
  const [access, setAccess] = useState<Access>(pairingKey ? { status: 'unpaired', pairingKey } : { status: 'loading' });

  function open(session: Session) {
    const client = createHouseholdClient((message) => {
      client.clear();
      // A late answer to an older session must not close the current one.
      setAccess((current) => current.status === 'paired' && current.client === client ? { status: 'unpaired', message } : current);
    });
    setAccess({ status: 'paired', session, client });
  }

  const checking = access.status === 'loading';
  useEffect(() => {
    if (!checking) return;
    let current = true;
    api<Session>('/session').then((session) => {
      if (current) open(session);
    }, (error) => {
      if (!current) return;
      setAccess(error instanceof ApiError && error.status === 401
        ? { status: 'unpaired' } : { status: 'failed', message: errorMessage(error) });
    });
    return () => { current = false; };
  }, [checking]);

  useEffect(() => {
    // The setup link asks for confirmation, even on a paired device.
    function offerPairing() {
      const key = takePairingKey();
      if (!key) return;
      setAccess((current) => {
        if (current.status === 'paired') current.client.clear();
        return { status: 'unpaired', pairingKey: key };
      });
    }
    window.addEventListener('hashchange', offerPairing);
    return () => window.removeEventListener('hashchange', offerPairing);
  }, []);

  switch (access.status) {
    case 'loading':
      return <main className="p-4"><Loading /></main>;
    case 'failed':
      return (
        <main className="mx-auto grid max-w-lg gap-4 px-4 py-12">
          <h1 className="text-xl font-semibold">Family meal planner</h1>
          <Fault message={access.message} onRetry={() => setAccess({ status: 'loading' })} />
        </main>
      );
    case 'unpaired':
      return <Pairing key={access.pairingKey} pairingKey={access.pairingKey} message={access.message} onPaired={open} />;
    case 'paired':
      return (
        <QueryClientProvider client={access.client}>
          <SessionProvider value={access.session}><Shell /></SessionProvider>
        </QueryClientProvider>
      );
  }
}
