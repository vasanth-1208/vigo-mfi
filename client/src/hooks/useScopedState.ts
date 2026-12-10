import { Dispatch, SetStateAction, useCallback, useState } from 'react';

/**
 * State whose value automatically resets to `defaultValue` whenever `scopeKey` changes
 * (during the same render pass, avoiding extra `useEffect` cascading renders).
 * Pass a stable/module-level `defaultValue` for non-primitive types.
 */
export function useScopedState<T>(
  defaultValue: T,
  scopeKey: string
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<{ scope: string; value: T }>({
    scope: scopeKey,
    value: defaultValue
  });

  const currentValue = state.scope === scopeKey ? state.value : defaultValue;

  const setScopedValue: Dispatch<SetStateAction<T>> = useCallback(
    (updater) => {
      setState((prev) => {
        const base = prev.scope === scopeKey ? prev.value : defaultValue;
        const next = typeof updater === 'function' ? (updater as (p: T) => T)(base) : updater;
        return { scope: scopeKey, value: next };
      });
    },
    [scopeKey, defaultValue]
  );

  return [currentValue, setScopedValue];
}

/**
 * Syncs paired route date and weekday state when an external valid `?date=YYYY-MM-DD`
 * URL parameter changes, while allowing independent local state updates afterward.
 */
export function useUrlRouteDate(
  validUrlDate: string | null,
  initialDate: string,
  initialDay: string,
  getDayNameFromDate: (dateStr: string) => string
): [string, (nextDate: string) => void, string, (nextDay: string) => void] {
  const [routeState, setRouteState] = useState<{ syncedUrl: string | null; date: string; day: string }>({
    syncedUrl: validUrlDate,
    date: initialDate,
    day: initialDay
  });

  const useIncomingUrl = Boolean(validUrlDate && routeState.syncedUrl !== validUrlDate);
  const selectedDate = useIncomingUrl && validUrlDate ? validUrlDate : routeState.date;
  const selectedDay = useIncomingUrl && validUrlDate ? getDayNameFromDate(validUrlDate) : routeState.day;

  const setSelectedDate = useCallback(
    (nextDate: string) =>
      setRouteState((prev) => ({
        syncedUrl: validUrlDate,
        date: nextDate,
        day: prev.syncedUrl === validUrlDate ? prev.day : (validUrlDate ? getDayNameFromDate(validUrlDate) : prev.day)
      })),
    [validUrlDate, getDayNameFromDate]
  );

  const setSelectedDay = useCallback(
    (nextDay: string) =>
      setRouteState((prev) => ({
        syncedUrl: validUrlDate,
        date: prev.syncedUrl === validUrlDate ? prev.date : (validUrlDate || prev.date),
        day: nextDay
      })),
    [validUrlDate]
  );

  return [selectedDate, setSelectedDate, selectedDay, setSelectedDay];
}
