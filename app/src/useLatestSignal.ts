import { useEffect, useRef } from "react";

/**
 * For requests made by a click: each call aborts the signal of the call before it and returns a new one, and leaving the
 * page aborts the last. After an await, check `signal.aborted` before touching the page.
 */
export function useLatestSignal(): () => AbortSignal {
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  return () => {
    current.current?.abort();
    current.current = new AbortController();
    return current.current.signal;
  };
}
