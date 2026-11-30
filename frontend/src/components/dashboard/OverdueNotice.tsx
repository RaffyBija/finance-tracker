import { useDueReview } from '../due/DueReviewProvider';
import { useOverdueEntries } from '../../hooks/useOverdueEntries';

// Avviso con "Registra" (apre il popup delle scadenze, sopra a un eventuale modale).
export default function OverdueNotice() {
  const overdue = useOverdueEntries();
  const { openDueEntries } = useDueReview();

  if (overdue.length === 0) return null;

  return (
    <div className="forecast-banner is-warn forecast-overdue">
      <span>
        {overdue.length === 1
          ? 'Hai 1 scadenza arretrata da registrare: questo calcolo non la include.'
          : `Hai ${overdue.length} scadenze arretrate da registrare: questo calcolo non le include.`}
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
