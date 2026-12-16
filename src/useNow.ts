import { useEffect, useState } from "react";

const MINUTE_MS = 60_000;

/**
 * Die aktuelle Ortszeit, erneuert zu jedem Minutenwechsel.
 *
 * Jeder Takt zielt neu auf die naechste volle Minute. Ein festes Intervall
 * liefe um den Versatz des Mounts nach und driftete mit jedem Ruhezustand.
 */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        setNow(new Date());
        schedule();
      }, MINUTE_MS - (Date.now() % MINUTE_MS));
    };
    schedule();
    return () => clearTimeout(timer);
  }, []);

  return now;
}
