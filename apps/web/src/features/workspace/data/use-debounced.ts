import { useEffect, useState } from "react";

/** The value, but only after it stopped changing for `ms` (used so a burst of `execution.summary_changed` makes one detail request). */
export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(value);
    }, ms);
    return () => {
      clearTimeout(t);
    };
  }, [value, ms]);
  return debounced;
}
