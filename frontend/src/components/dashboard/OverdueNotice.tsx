import { useDueReview } from '../due/DueReviewProvider';
import { useOverdueEntries } from '../../hooks/useOverdueEntries';

// Riga "scadenze arretrate" con "Registra" (apre il popup delle scadenze, sopra a un
// eventuale modale).
export default function OverdueNotice() {
  const overdue = useOverdueEntries();
  const { openDueEntries } = useDueReview();

  if (overdue.length === 0) return null;

  return (
    <div className="overdue-row">
      <span className="overdue-row-text">
        {overdue.length === 1
          ? '1 scadenza arretrata, non inclusa nel calcolo'
          : `${overdue.length} scadenze arretrate, non incluse nel calcolo`}
      </span>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={(e) => {
          // Questo bottone sparisce dopo la registrazione: dentro un modale il focus
          // va lasciato sul modale, a cui il popup lo restituisce chiudendosi.
          e.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
          openDueEntries(overdue);
        }}
      >
        Registra
      </button>
    </div>
  );
}
