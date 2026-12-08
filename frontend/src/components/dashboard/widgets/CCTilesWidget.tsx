import { limitUsage } from '../../../utils/creditLimit';
import { useNavigate } from 'react-router-dom';
import { useAccounts } from '../../../hooks/useAccounts';
import { useFormatCurrency } from '../../../hooks/useFormatCurrency';

// Tessera KPI per singola CC: debito + % utilizzo. Una tessera per carta.
// Soglia colore allineata alla barra di AccountCard (≥80% danger, ≥50% warn).
const usageTone = (pct: number) => (pct >= 80 ? 'is-danger' : pct >= 50 ? 'is-warn' : 'is-ok');

export default function CCTilesWidget() {
  const navigate = useNavigate();
  const { data: accounts = [], isError } = useAccounts();
  const { formatCurrency } = useFormatCurrency();

  if (isError) {
    return (
      <div className="dashboard-tile dashboard-tile-cc">
        <span className="dashboard-tile-label">Carte</span>
        <span className="dashboard-tile-figure-muted">Errore caricamento</span>
      </div>
    );
  }

  const cards = accounts.filter((a) => a.type === 'CREDIT_CARD');
  if (cards.length === 0) return null;

  return (
    <>
      {cards.map((card) => {
        const debt = Math.abs(card.balance);
        const { pct, label } = limitUsage(card);
        const tone = card.creditLimit ? usageTone(pct) : 'is-ok';
        return (
          <button
            key={card.id}
            type="button"
            className={`dashboard-tile dashboard-tile-cc ${tone}`}
            onClick={() => navigate(`/accounts/${card.id}`)}
            aria-label={`Carta ${card.name}: debito ${formatCurrency(debt)}, apri dettaglio`}
          >
            <span className="dashboard-tile-label">
              <span className="dashboard-tile-dot" style={{ backgroundColor: card.color }} />
              {card.name}
            </span>
            <span className="dashboard-tile-figure">{formatCurrency(debt)}</span>
            {card.creditLimit ? (
              <span className="dashboard-tile-meta">
                {Math.round(pct)}% {label} · limite {formatCurrency(card.creditLimit)}
              </span>
            ) : (
              <span className="dashboard-tile-meta">Nessun limite</span>
            )}
          </button>
        );
      })}
    </>
  );
}
