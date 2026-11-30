import { usePending } from '../contexts/PendingContext';
import { useAccounts } from './useAccounts';
import { buildDueEntries, type DueEntry } from '../components/due/dueEntries';
import { toLocalDateString } from '../utils/budget';

/** Scadenze con data precedente a oggi ancora da registrare: la stima non le include. */
export function useOverdueEntries(): DueEntry[] {
  const { recurringDueData, plannedDueData, installmentDueData } = usePending();
  const { data: accounts = [] } = useAccounts();
  return buildDueEntries({
    recurring: recurringDueData,
    planned: plannedDueData,
    installments: installmentDueData,
    accounts,
    today: toLocalDateString(),
  }).filter((e) => e.daysOverdue > 0);
}
