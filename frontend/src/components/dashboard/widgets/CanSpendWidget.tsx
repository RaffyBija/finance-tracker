import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck, CircleAlert, TriangleAlert, CircleDashed, type LucideIcon } from 'lucide-react';
import { useForecast } from '../../../hooks/useAnalytics';
import { useFormatCurrency } from '../../../hooks/useFormatCurrency';
import { useOverdueEntries } from '../../../hooks/useOverdueEntries';
import { toLocalDateString } from '../../../utils/budget';
import { withArticle } from '../../../utils/date';
import { spendableAccounts } from '../../../utils/accountRole';
import { SkeletonCard } from '../../shared/Skeleton';
import AffordModal from '../AffordModal';
import OverdueNotice from '../OverdueNotice';
import type { Forecast } from '../../../types';

const VERDICT_ICON: Record<Forecast['verdict']['state'], { Icon: LucideIcon; tone: string }> = {
  ok: { Icon: CircleCheck, tone: 'is-ok' },
  tight: { Icon: CircleAlert, tone: 'is-warn' },
  risk: { Icon: TriangleAlert, tone: 'is-danger' },
  uncovered: { Icon: TriangleAlert, tone: 'is-danger' },
  unknown: { Icon: CircleDashed, tone: 'is-neutral' },
};

const joinNames = (names: string[]) => names.join(', ');

// Widget "Puoi spendere": quanto puoi spendere in tutto fino al giorno prima dello
// stipendio (impegni già tolti), se con le spese abituali ci arrivi, e cosa resta
// fuori dalla cifra (margine dei conti di addebito, risparmi). Unico ingresso a
// "Posso permettermelo?" della dashboard.
export default function CanSpendWidget() {
  const { formatCurrency } = useFormatCurrency();
  const { data: forecast, isLoading, isError } = useForecast();
  const overdueCount = useOverdueEntries().length;
  const [simulating, setSimulating] = useState(false);

  if (isLoading) return <SkeletonCard />;
  if (isError || !forecast) {
    return (
      <section className="card spend">
        <h2 className="spend-title">Puoi spendere</h2>
        <p className="spend-empty">
          {isError ? 'Errore nel calcolo della stima. Riprova più tardi.' : 'Nessun dato disponibile per la stima.'}
        </p>
      </section>
    );
  }

  const { payPeriod, verdict, stages, margin, savings, cover, unassigned, accountAlerts, recoverable } = forecast;
  const [first, ...later] = stages;
  const today = toLocalDateString();
  // Cifra valida solo per oggi (arriva un'entrata): la tappa successiva la completa.
  const todayOnly = first.until === today && later.length > 0;
  const nextStage = todayOnly ? later[0] : null;
  const otherStages = todayOnly ? later.slice(1) : later;

  const group = spendableAccounts(forecast);
  const showGroup = forecast.mode === 'split' || group.length > 1;
  // Mai "ci stai" se un impegno resta scoperto fuori dallo spendibile: il margine
  // (o un conto) che va sotto prende il posto dell'esito, in ambra, e non si ripete sotto.
  const marginShort = margin && margin.amount < 0 ? margin : null;
  const alertShort = marginShort ? null : accountAlerts.find((a) => a.severity === 'commitments') ?? null;
  const holdsButShort = ['ok', 'tight', 'unknown'].includes(verdict.state) && (marginShort || alertShort)
    ? marginShort
      ? { what: `il margine su ${joinNames(marginShort.accountNames)}`, amount: -marginShort.amount, date: marginShort.date, donor: null }
      : { what: alertShort!.name, amount: alertShort!.amount, date: alertShort!.date, donor: alertShort!.donor }
    : null;
  const { Icon, tone } = holdsButShort ? { Icon: CircleAlert, tone: 'is-warn' } : VERDICT_ICON[verdict.state];
  const alerts = holdsButShort && alertShort ? accountAlerts.filter((a) => a !== alertShort) : accountAlerts;

  const hasLedger = !!margin || !!savings;
  const hasChecks = alerts.length > 0 || unassigned.length > 0 || overdueCount > 0;
  const showRecover = verdict.state === 'risk' && recoverable.length > 0;
  const hasAside = hasLedger || hasChecks;

  return (
    <section className="card spend" aria-labelledby="spend-title">
      <h2 id="spend-title" className="spend-title">Puoi spendere</h2>
      <p className="spend-period">
        {/* Se la cifra vale solo oggi, la fine del periodo la dice la riga sotto la cifra. */}
        {!todayOnly && <>fino {withArticle('al', forecast.eveDate)} · </>}
        {payPeriod.configured
          ? <>stipendio {withArticle('il', payPeriod.nextPayday)}</>
          : <Link to="/profile#preferenze" className="spend-link">Imposta il periodo di paga</Link>}
      </p>

      <div className={`spend-body${hasAside ? ' has-aside' : ''}`}>
        <div className="spend-main">
          <p className="spend-figure">
            {formatCurrency(first.amount)}
          </p>
          {todayOnly && nextStage ? (
            <p className="spend-stage">
              <span className="spend-stage-today">Disponibili oggi.</span>{' '}
              Con le entrate previste: <strong>{formatCurrency(nextStage.amount)}</strong> fino {withArticle('al', nextStage.until)}
            </p>
          ) : first.until !== forecast.eveDate && (
            <p className="spend-stage">fino {withArticle('al', first.until)}</p>
          )}
          {otherStages.map((s) => (
            <p key={s.until} className="spend-stage">
              poi <strong>{formatCurrency(s.amount)}</strong> fino {withArticle('al', s.until)}
            </p>
          ))}

          {showGroup && (
            <ul className="spend-accounts" aria-label="Conti inclusi">
              {group.map((a) => (
                <li key={a.id}>
                  <span className="spend-dot" style={{ backgroundColor: a.color ?? '#a8a29e' }} aria-hidden="true" />
                  {a.name}
                  <span className="spend-accounts-amount">{formatCurrency(a.balance)}</span>
                </li>
              ))}
            </ul>
          )}

          <p className={`spend-verdict ${tone}`}>
            <Icon size={16} aria-hidden="true" />
            <span>
              {holdsButShort ? (
                `Lo spendibile regge, ma ${holdsButShort.what} va sotto di ${formatCurrency(holdsButShort.amount)}${holdsButShort.date ? ` ${withArticle('dal', holdsButShort.date)}` : ''}${holdsButShort.donor ? `: sposta da ${holdsButShort.donor.name}` : ''}`
              ) : <>
              {verdict.state === 'ok' && `Ci stai: dovrebbero avanzarti circa ${formatCurrency(verdict.surplus ?? 0)}`}
              {verdict.state === 'tight' && 'Ci stai di poco'}
              {verdict.state === 'risk' && (
                `Di questo passo ti mancano circa ${formatCurrency(verdict.shortfall)}${verdict.redDate ? `, ${withArticle('dal', verdict.redDate)}` : ''}`
              )}
              {verdict.state === 'uncovered' && (
                `Impegni non coperti: mancano fino a ${formatCurrency(verdict.shortfall)}${verdict.redDate ? ` ${withArticle('dal', verdict.redDate)}` : ''}`
              )}
              {verdict.state === 'unknown' && 'Impegni coperti; spese abituali non ancora stimabili'}
              </>}
            </span>
          </p>
          {cover.length > 0 && (
            <p className="spend-cover">
              Puoi coprirli con:{' '}
              {cover.map((c, i) => (
                <span key={`${c.source}-${c.name}`}>
                  {i > 0 && ', '}
                  {c.source === 'margin' ? 'margine' : 'risparmi'} {c.name} <strong>{formatCurrency(c.amount)}</strong>
                  {c.source === 'savings' && ' (riserva per imprevisti)'}
                </span>
              ))}
            </p>
          )}

          <button type="button" className="btn btn-secondary btn-sm spend-ask" onClick={() => setSimulating(true)}>
            Posso permettermelo?
          </button>

          {showRecover && (
            <div className="spend-section">
              <h3 className="spend-caption">Dove puoi recuperare</h3>
              <ul className="spend-ledger">
                {recoverable.map((c) => (
                  <li key={c.categoryId} className="spend-ledger-row">
                    <span className="spend-recover-name">
                      <span aria-hidden="true">{c.icon || '•'}</span> {c.name}
                    </span>
                    <span className="spend-ledger-amount">~{formatCurrency(c.expected)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {hasAside && (
          <div className="spend-aside">
            {hasLedger && (
              <div className="spend-section">
                <h3 className="spend-caption">Fuori dallo spendibile</h3>
                <ul className="spend-ledger">
                  {margin && (
                    <li>
                      <div className="spend-ledger-row">
                        <span>Margine su {joinNames(margin.accountNames)}</span>
                        <span className={`spend-ledger-amount${margin.amount < 0 ? ' is-negative' : ''}`}>
                          {formatCurrency(margin.amount)}
                        </span>
                      </div>
                      <p className="spend-ledger-meta">
                        {margin.amount < 0
                          ? <>
                              {holdsButShort ? 'il minimo previsto' : margin.date ? `sotto zero ${withArticle('dal', margin.date)}` : 'il minimo previsto'}
                              {margin.donor && <>, sposta da {margin.donor.name}</>}
                            </>
                          : 'il minimo previsto dopo gli addebiti'}
                      </p>
                      {margin.unassigned > 0 && (
                        <p className="spend-ledger-meta">include {formatCurrency(margin.unassigned)} di scadenze senza conto</p>
                      )}
                    </li>
                  )}
                  {savings && (
                    <li>
                      <div className="spend-ledger-row">
                        <span>{joinNames(savings.accountNames)}</span>
                        <span className="spend-ledger-amount is-muted">{formatCurrency(savings.amount)}</span>
                      </div>
                      <p className="spend-ledger-meta">risparmi, non contati</p>
                    </li>
                  )}
                </ul>
              </div>
            )}

            {hasChecks && (
              <div className="spend-section">
                <h3 className="spend-caption">Da controllare</h3>
                <ul className="spend-ledger">
                  {alerts.map((a) => (
                    <li key={a.id}>
                      <div className="spend-ledger-row">
                        <span>{a.name} sotto zero {withArticle('dal', a.date)}</span>
                        <span className={`spend-ledger-amount ${a.severity === 'commitments' ? 'is-negative' : 'is-warn'}`}>
                          {formatCurrency(-a.amount)}
                        </span>
                      </div>
                      <p className="spend-ledger-meta">
                        {a.severity === 'commitments' ? 'con i soli impegni' : 'con le spese abituali'}
                        {a.donor && <>; sposta da {a.donor.name}</>}
                      </p>
                    </li>
                  ))}
                  {unassigned.map((u, i) => (
                    <li key={i}>
                      <div className="spend-ledger-row">
                        <span>{u.label}</span>
                        <span className="spend-ledger-amount">{formatCurrency(u.amount)}</span>
                      </div>
                      <p className="spend-ledger-meta">{withArticle('il', u.date)}, senza conto</p>
                    </li>
                  ))}
                  {overdueCount > 0 && <li><OverdueNotice /></li>}
                </ul>
              </div>
            )}

          </div>
        )}
      </div>

      <details className="spend-details">
        <summary>Come si calcola</summary>
        <dl className="spend-calc">
          <div className="is-start">
            <dt>Saldo di oggi{showGroup && ` (${joinNames(group.map((a) => a.name))})`}</dt>
            <dd>{formatCurrency(forecast.currentBalance)}</dd>
          </div>
          <div>
            <dt>+ Entrate previste</dt>
            <dd>{formatCurrency(forecast.known.income)}</dd>
          </div>
          <div>
            <dt>− Impegni (ricorrenti, pianificate, carte)</dt>
            <dd>{formatCurrency(forecast.known.expenses)}</dd>
          </div>
          <div className="is-total">
            <dt>= Resta dopo gli impegni</dt>
            <dd className={forecast.atEve.standard < 0 ? 'is-negative' : undefined}>{formatCurrency(forecast.atEve.standard)}</dd>
          </div>
          <div>
            <dt>− Spesa abituale stimata</dt>
            <dd>{formatCurrency(forecast.rhythm.remaining)}</dd>
          </div>
          <div className="is-total">
            <dt>= Stima {withArticle('al', forecast.eveDate)}</dt>
            <dd className={forecast.atEve.withRhythm < 0 ? 'is-negative' : undefined}>{formatCurrency(forecast.atEve.withRhythm)}</dd>
          </div>
        </dl>
      </details>

      {simulating && <AffordModal onClose={() => setSimulating(false)} />}
    </section>
  );
}
