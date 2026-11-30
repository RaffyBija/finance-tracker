import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock } from 'lucide-react';
import { useForecast } from '../../hooks/useAnalytics';
import { useFormatCurrency } from '../../hooks/useFormatCurrency';
import { withArticle } from '../../utils/date';
import { SkeletonCard } from '../shared/Skeleton';
import AffordModal from './AffordModal';
import OverdueNotice from './OverdueNotice';
import type { Forecast } from '../../types';

// Vista "Stima realistica" della card Andamento del saldo: quanto si può spendere
// in totale fino al giorno prima del prossimo stipendio (impegni già tolti), se con
// le spese abituali ci si arriva, e cosa fare. Chrome/titolo dal genitore.

const VERDICT_TONE: Record<Forecast['verdict']['state'], string> = {
  ok: 'is-ok',
  tight: 'is-warn',
  risk: 'is-danger',
  uncovered: 'is-danger',
  unknown: 'is-neutral',
};

function VerdictBanner({ forecast }: { forecast: Forecast }) {
  const { formatCurrency } = useFormatCurrency();
  const { verdict, rhythm } = forecast;
  const toEve = withArticle('al', forecast.eveDate);
  const spent = formatCurrency(rhythm.remaining);

  return (
    <p className={`forecast-banner ${VERDICT_TONE[verdict.state]}`}>
      {verdict.state === 'ok' && (
        <><strong>Ci stai.</strong> Le spese abituali fino {toEve} pesano circa {spent}: dovrebbero avanzarti circa {formatCurrency(verdict.surplus ?? 0)}.</>
      )}
      {verdict.state === 'tight' && (
        <><strong>Ci stai di poco.</strong> In un periodo più caro del solito andresti sotto: rimanda il non necessario.</>
      )}
      {verdict.state === 'risk' && (
        <><strong>Ti mancano circa {formatCurrency(verdict.shortfall)}.</strong> Le spese abituali fino {toEve} pesano circa {spent}.{verdict.redDate && ` Continuando così finisci i soldi intorno ${withArticle('al', verdict.redDate)}.`}</>
      )}
      {verdict.state === 'uncovered' && (
        <>
          <strong>Gli impegni non sono coperti.</strong>
          {verdict.redDate && ` A partire ${withArticle('dal', verdict.redDate)}`}
          {verdict.blockingLabel && `, con «${verdict.blockingLabel}»,`}
          {' '}mancano fino a {formatCurrency(verdict.shortfall)}.
        </>
      )}
      {verdict.state === 'unknown' && (
        <><strong>Impegni coperti.</strong> Non ci sono ancora abbastanza spese registrate per stimare quelle abituali.</>
      )}
    </p>
  );
}

export default function ForecastView() {
  const { formatCurrency } = useFormatCurrency();
  const { data: forecast, isLoading, isError } = useForecast();
  const [simulating, setSimulating] = useState(false);

  if (isLoading) return <SkeletonCard />;
  if (isError) return <div className="forecast-empty">Errore nel calcolo della stima. Riprova più tardi.</div>;
  if (!forecast) return <div className="forecast-empty">Nessun dato disponibile per la stima.</div>;

  const { payPeriod, currentBalance, known, rhythm, atEve, stages, verdict, accountAlerts, recoverable } = forecast;
  const [first, ...later] = stages;
  const toEve = withArticle('al', forecast.eveDate);

  return (
    <>
      <div className="forecast-hero">
        <span className="forecast-hero-label">Puoi ancora spendere</span>
        <span className={`forecast-hero-value${first.amount <= 0 ? ' is-negative' : ''}`}>
          {formatCurrency(first.amount)}
        </span>
        <span className="forecast-hero-sub">
          in tutto{' '}
          {/* Senza periodo di paga e con più tappe, "fine mese" non varrebbe per questa cifra. */}
          {!payPeriod.configured && later.length === 0 ? 'fino a fine mese' : `fino ${withArticle('al', first.until)}`}
          , impegni già tolti
          {payPeriod.configured && ` · stipendio ${withArticle('il', payPeriod.nextPayday)}`}
        </span>
        {later.map((s) => (
          <span key={s.until} className="forecast-hero-stage">
            Con le entrate previste: fino {withArticle('al', s.until)} al massimo {formatCurrency(s.amount)} in tutto
          </span>
        ))}
        {!payPeriod.configured && (
          <Link to="/profile#preferenze" className="forecast-setup-link">
            <CalendarClock size={13} /> Imposta il periodo di paga
          </Link>
        )}
      </div>

      <div className="forecast-banners">
        <VerdictBanner forecast={forecast} />
        {accountAlerts.map((a) => (
          <p key={a.id} className={`forecast-banner ${a.severity === 'commitments' ? 'is-danger' : 'is-warn'}`}>
            «{a.name}» scoperto {withArticle('dal', a.date)}: mancano fino a {formatCurrency(a.amount)}.
            {a.donor && ` Sposta almeno ${formatCurrency(a.amount)} da «${a.donor.name}» prima di quella data.`}
          </p>
        ))}
        <OverdueNotice />
      </div>

      {verdict.state === 'risk' && recoverable.length > 0 && (
        <div className="forecast-recover">
          <h3 className="forecast-recover-title">Dove puoi recuperare (spesa abituale fino {toEve})</h3>
          <ul className="forecast-recover-list">
            {recoverable.map((c) => (
              <li key={c.categoryId} className="forecast-recover-item">
                <span
                  className="forecast-recover-icon"
                  style={{ backgroundColor: (c.color ?? '#0d9488') + '22' }}
                  aria-hidden="true"
                >
                  {c.icon || '•'}
                </span>
                <span className="forecast-recover-name">{c.name}</span>
                <span className="forecast-recover-amount">~ {formatCurrency(c.expected)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button type="button" className="btn btn-primary btn-md btn-block" onClick={() => setSimulating(true)}>
        Posso permettermelo?
      </button>

      <details className="forecast-details">
        <summary className="forecast-details-summary">Come si calcola</summary>
        <div className="forecast-waterfall">
          <div className="forecast-wf-row is-start">
            <span className="forecast-wf-label">Saldo di oggi</span>
            <span className="forecast-wf-amount">{formatCurrency(currentBalance)}</span>
          </div>
          <div className="forecast-wf-row">
            <span className="forecast-wf-label">+ Entrate previste</span>
            <span className="forecast-wf-amount is-income">{formatCurrency(known.income)}</span>
          </div>
          <div className="forecast-wf-row">
            <span className="forecast-wf-label">− Impegni (ricorrenti, pianificate, carte)</span>
            <span className="forecast-wf-amount is-expense">{formatCurrency(known.expenses)}</span>
          </div>
          <div className="forecast-wf-row is-total">
            <span className="forecast-wf-label">= Resta dopo gli impegni ({toEve})</span>
            <span className={`forecast-wf-amount${atEve.standard < 0 ? ' is-expense' : ''}`}>
              {formatCurrency(atEve.standard)}
            </span>
          </div>
          <div className="forecast-wf-row">
            <span className="forecast-wf-label">− Spesa abituale stimata</span>
            <span className="forecast-wf-amount is-expense">{formatCurrency(rhythm.remaining)}</span>
          </div>
          <div className="forecast-wf-row is-total">
            <span className="forecast-wf-label">= Stima {toEve}</span>
            <span className={`forecast-wf-amount${atEve.withRhythm < 0 ? ' is-expense' : ''}`}>
              {formatCurrency(atEve.withRhythm)}
            </span>
          </div>
        </div>
      </details>

      {simulating && <AffordModal onClose={() => setSimulating(false)} />}
    </>
  );
}
