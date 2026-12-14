import { useEffect, useState } from 'react';

/** While the local model answers, which can take minutes: how long it has been, so the page never looks stuck. The page stays usable. */
export function SlowWait() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, []);
  const minutes = Math.floor((now - start) / 60_000);
  return (
    <p className="alert plain" role="status">
      The local model is working. This can take a few minutes.{minutes > 0 ? ` ${minutes} minute${minutes === 1 ? '' : 's'} so far.` : ''} You can use other pages meanwhile.
    </p>
  );
}
