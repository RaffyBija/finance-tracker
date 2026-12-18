import { useCallback, useMemo, useState } from 'react';
import { useAccounts } from './useAccounts';

// Si salvano i conti ESCLUSI: un conto creato dopo entra da solo nel piano.
// (La vecchia chiave 'budgetAccountIds' salvava gli inclusi e lasciava fuori i conti nuovi.)
const STORAGE_KEY = 'budgetExcludedAccountIds';

function readStored(): string[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

function writeStored(ids: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    /* storage non disponibile: la scelta vale solo per la sessione */
  }
}

/**
 * Selezione dei conti BANK inclusi nel piano del periodo, condivisa tra il box della
 * pagina Budget e il modal delle proposte (stessa istanza passata come prop).
 * Persistiti in localStorage gli esclusi; default = tutti i conti BANK.
 */
export function useBudgetAccounts() {
  const { data: accounts = [] } = useAccounts();
  // I cointestati non sono denaro personale: il piano non li considera mai.
  const bankAccounts = useMemo(() => accounts.filter((a) => a.type === 'BANK' && a.role !== 'SHARED'), [accounts]);
  const [excluded, setExcluded] = useState<string[]>(() => readStored() ?? []);

  // Esclusi ignoti (conti archiviati/eliminati) non contano; se restasse fuori tutto
  // => tutti i conti (i budget contano la spesa di tutti i conti: stesso perimetro).
  const selectedIds = useMemo(() => {
    const valid = bankAccounts.filter((a) => !excluded.includes(a.id)).map((a) => a.id);
    return valid.length > 0 ? valid : bankAccounts.map((a) => a.id);
  }, [excluded, bankAccounts]);

  const update = useCallback((ids: string[]) => {
    setExcluded(ids);
    writeStored(ids);
  }, []);

  const toggle = useCallback(
    (id: string) => {
      if (selectedIds.includes(id)) {
        // Almeno un conto incluso: niente ambiguità [] / "nessun filtro" a valle.
        if (selectedIds.length <= 1) return;
        update([...excluded, id]);
      } else {
        update(excluded.filter((x) => x !== id));
      }
    },
    [selectedIds, excluded, update],
  );

  const selectAll = useCallback(() => update([]), [update]);

  const allSelected = bankAccounts.length > 0 && selectedIds.length === bankAccounts.length;
  // Tutti i BANK selezionati => nessun filtro (cache stabile); sottoinsieme => lista al backend.
  const accountIdsParam = useMemo(
    () => (allSelected || selectedIds.length === 0 ? undefined : selectedIds),
    [allSelected, selectedIds],
  );
  const selectedNames = useMemo(
    () => bankAccounts.filter((a) => selectedIds.includes(a.id)).map((a) => a.name),
    [bankAccounts, selectedIds],
  );

  return { bankAccounts, selectedIds, selectedNames, allSelected, accountIdsParam, toggle, selectAll };
}

export type BudgetAccountsState = ReturnType<typeof useBudgetAccounts>;
