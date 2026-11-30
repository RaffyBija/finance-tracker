import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForecast } from '../../../hooks/useAnalytics';
import { useFormatCurrency } from '../../../hooks/useFormatCurrency';
import { useOverdueEntries } from '../../../hooks/useOverdueEntries';
import { withArticle } from '../../../utils/date';
import AffordModal from '../AffordModal';
import type { Forecast } from '../../../types';

const VERDICT_LINE: Record<Forecast['verdict']['state'], { text: string; tone: string } | null> = {
  ok: { text: 'Ci stai', tone: 'is-ok' },
  tight: { text: 'Ci stai di poco', tone: 'is-warn' },
  risk: { text: 'Rischi di restare scoperto', tone: 'is-danger' },
  uncovered: { text: 'Impegni non coperti', tone: 'is-danger' },
  unknown: null,
};

// Tessera KPI "Puoi spendere": quanto si può spendere in tutto fino alla prima tappa
// (stessa stima della "Stima realistica"). Il click apre la Proiezione; sotto, il
// simulatore "Posso permettermelo?".
export default function CanSpendTile() {
  const navigate = useNavigate();
  const { formatCurrency } = useFormatCurrency();
  const { data: forecast, isLoading, isError } = useForecast();
  const [simulating, setSimulating] = useState(false);
  const hasOverdue = useOverdueEntries().length > 0;

  if (isLoading || isError || !forecast) {
    return (
      <div className="dashboard-tile dashboard-tile-empty">
        <span className="dashboard-tile-label">Puoi spendere</span>
        <span className="dashboard-tile-figure-muted">
          {isLoading ? '…' : isError ? 'Errore caricamento' : 'Stima non disponibile'}
        </span>
      </div>
    );
  }

  const { stages, verdict, accountAlerts } = forecast;
  const { amount, until } = stages[0];
  // Un verdetto già rosso resta; su uno positivo (o neutro) prevalgono, in ordine,
  // il singolo conto a rischio e le scadenze che la stima non vede.
  let line = VERDICT_LINE[verdict.state];
  if (['ok', 'tight', 'unknown'].includes(verdict.state)) {
    if (accountAlerts.length > 0) {
      const tone = accountAlerts.some((a) => a.severity === 'commitments') ? 'is-danger' : 'is-warn';
      line = { text: 'Un conto rischia di andare sotto', tone };
    } else if (hasOverdue) {
      line = { text: 'Hai scadenze arretrate da registrare', tone: 'is-warn' };
    }
  }

  return (
    <div className="can-spend">
      <button type="button" className="dashboard-tile" onClick={() => navigate('/projection')}>
        <span className="dashboard-tile-label">Puoi spendere</span>
        <span className={`dashboard-tile-figure${amount <= 0 ? ' is-expense' : ''}`}>
          {formatCurrency(amount)}
        </span>
        <span className="dashboard-tile-meta">in tutto, fino {withArticle('al', until)}</span>
        {line && <span className={`can-spend-verdict ${line.tone}`}>{line.text}</span>}
      </button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSimulating(true)}>
        Posso permettermelo?
      </button>
      {simulating && <AffordModal onClose={() => setSimulating(false)} />}
    </div>
  );
}
