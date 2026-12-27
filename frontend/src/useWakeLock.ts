import { useEffect, useState } from 'react';

/** Keeps the screen on while the component is mounted. Returns whether the screen can turn off all the same. */
export function useWakeLock() {
  const [canTurnOff, setCanTurnOff] = useState(false);

  useEffect(() => {
    let mounted = true;
    let held: WakeLockSentinel | undefined;
    // The browser releases the lock of a hidden page. That is no problem, because the page asks again when it returns.
    const report = () => { if (mounted && !held && document.visibilityState === 'visible') setCanTurnOff(true); };

    async function request() {
      if (document.visibilityState !== 'visible' || (held && !held.released)) return;
      try {
        // Without support, or without HTTPS, `wakeLock` is undefined, and this line throws as well.
        const lock = await navigator.wakeLock.request('screen');
        if (!mounted || (held && !held.released)) {
          void lock.release();
          return;
        }
        held = lock;
        setCanTurnOff(false);
        lock.addEventListener('release', () => {
          if (held !== lock) return;
          held = undefined;
          report();
        });
      } catch {
        report();
      }
    }

    void request();
    document.addEventListener('visibilitychange', request);
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', request);
      void held?.release();
    };
  }, []);

  return canTurnOff;
}
