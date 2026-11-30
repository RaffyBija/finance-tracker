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

// Widget "Puoi spendere": UNA risposta sui soldi variabili (i conti "Spese
// quotidiane": quanto puoi spendere fino al giorno prima dello stipendio, impegni
// già tolti) e un esito contro le spese abituali pagate da quei conti. Tutto il
// resto (conti di addebito, risparmi, cose da controllare, calcolo) sta chiuso in
// "Dettagli". Unico ingresso a "Posso permettermelo?" della dashboard.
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

  const { payPeriod, verdict, stages, margin, savings, cover, unassigned, accountAlerts, rhythm } = forecast;
  const manual = forecast.manual ?? []; // backend precedente durante il deploy
  const [first, ...later] = stages;
  const today = toLocalDateString();
  // Cifra valida solo per oggi (arriva un'entrata): la tappa successiva la completa.
  const todayOnly = first.until === today && later.length > 0;
  const nextStage = todayOnly ? later[0] : null;
  const otherStages = todayOnly ? later.slice(1) : later;

  const group = spendableAccounts(forecast);
  const showGroup = forecast.mode === 'split' || group.length > 1;
  const { Icon, tone } = VERDICT_ICON[verdict.state];
  // I conti di addebito non toccano l'esito: un margine sotto zero va tra le cose da controllare.
  const marginShort = margin && margin.amount < 0 ? margin : null;

  // L'esito parla della stessa cifra: spese abituali pagate da questi conti contro lo spendibile.
  const usualText = `Spese abituali su ${joinNames(group.map((a) => a.name))} ~${formatCurrency(rhythm.remaining)}`;
  const coveredTotal = cover.reduce((s, c) => s + c.amount, 0);
  const uncoveredLeft = verdict.shortfall - coveredTotal;
  const checksCount = (marginShort ? 1 : 0) + accountAlerts.length + unassigned.length + manual.length + overdueCount;
  const usual = rhythm.usual;
  // Parte delle spese abituali che di solito passa da carte o altri conti: pesa
  // sul loro addebito/margine o cade dopo lo stipendio, non su questa cifra.
  const elsewhere = usual && forecast.daysRemaining > 0 ? usual.remaining - rhythm.remaining : 0;

  return (
    <section className="card spend" aria-labelledby="spend-title">
      <div className="spend-head">
        <h2 id="spend-title" className="spend-title">Puoi spendere</h2>
        <p className="spend-period">
          {/* Se la cifra vale solo oggi, la fine del periodo la dice la riga sotto la cifra. */}
          {!todayOnly && <>fino {withArticle('al', forecast.eveDate)} · </>}
          {payPeriod.configured
            ? <>stipendio {withArticle('il', payPeriod.nextPayday)}</>
            : <Link to="/profile#preferenze" className="spend-link">Imposta il periodo di paga</Link>}
        </p>
      </div>

      <p className="spend-figure">{formatCurrency(first.amount)}</p>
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

      <p className={`spend-verdict ${tone}`}>
        <Icon size={16} aria-hidden="true" />
        <span>
          {verdict.state === 'ok' && `${usualText}: dovrebbero avanzarti ~${formatCurrency(verdict.surplus ?? 0)}`}
          {verdict.state === 'tight' && `${usualText}: ci stai di poco`}
          {verdict.state === 'risk' && (
            `${usualText}: ne mancano ~${formatCurrency(verdict.shortfall)}${verdict.redDate ? ` ${withArticle('dal', verdict.redDate)}` : ''}`
          )}
          {verdict.state === 'uncovered' && (
            `Impegni non coperti: mancano fino a ${formatCurrency(verdict.shortfall)}${verdict.redDate ? ` ${withArticle('dal', verdict.redDate)}` : ''}`
          )}
          {verdict.state === 'unknown' && 'Impegni coperti; spese abituali non ancora stimabili'}
        </span>
      </p>

      <button type="button" className="btn btn-primary btn-sm spend-ask" onClick={() => setSimulating(true)}>
        Posso permettermelo?
      </button>

      <details className="spend-details">
        <summary>
          Dettagli
          {checksCount > 0 && <span className="spend-details-badge"> · {checksCount} da controllare</span>}
        </summary>

        <div className="spend-details-body">
          {checksCount > 0 && (
            <div className="spend-section">
              <h3 className="spend-caption">Da controllare</h3>
              <ul className="spend-ledger">
                {marginShort && (
                  <li>
                    <div className="spend-ledger-row">
                      <span>Margine su {joinNames(marginShort.accountNames)}</span>
                      <span className="spend-ledger-amount is-negative">{formatCurrency(marginShort.amount)}</span>
                    </div>
                    <p className="spend-ledger-meta">
                      {marginShort.date ? `sotto zero ${withArticle('dal', marginShort.date)}` : 'il minimo previsto'} dopo gli addebiti
                      {marginShort.donor && <>, sposta da {marginShort.donor.name}</>}
                      {marginShort.unassigned > 0 && <>; include {formatCurrency(marginShort.unassigned)} di uscite senza conto</>}
                    </p>
                  </li>
                )}
                {accountAlerts.map((a) => (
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
                    <p className="spend-ledger-meta">{withArticle('il', u.date)}, conto non incluso: pesa sul margine</p>
                  </li>
                ))}
                {manual.map((m, i) => (
                  <li key={`m${i}`}>
                    <div className="spend-ledger-row">
                      <span>{m.label}</span>
                      <span className="spend-ledger-amount is-muted">{formatCurrency(m.amount)}</span>
                    </div>
                    <p className="spend-ledger-meta">{withArticle('il', m.date)}, pagamento manuale: non contata</p>
                  </li>
                ))}
                {overdueCount > 0 && <li><OverdueNotice /></li>}
              </ul>
            </div>
          )}

          {usual && usual.groups.length > 0 && (
            <div className="spend-section">
              <h3 className="spend-caption">Spese abituali ancora da fare: {formatCurrency(usual.remaining)}</h3>
              <ul className="spend-ledger">
                {usual.groups.map((g) => (
                  <li key={g.id}>
                    <div className="spend-ledger-row">
                      <span className="spend-group-name">
                        {g.icon && <span aria-hidden="true">{g.icon} </span>}{g.name}
                      </span>
                      <span className={`spend-ledger-amount${g.remaining === 0 ? ' is-muted' : ''}`}>
                        {formatCurrency(g.remaining)}
                      </span>
                    </div>
                    <p className="spend-ledger-meta">
                      di solito {formatCurrency(g.usual)}, già spesi {formatCurrency(g.spent)}
                    </p>
                  </li>
                ))}
              </ul>
              {elsewhere > 1 && (
                <p className="spend-note">
                  Di queste, {formatCurrency(elsewhere)} di solito passano da carte o da altri conti: non pesano su questa cifra.
                </p>
              )}
              {usual.oneOffSpent > 0 && (
                <p className="spend-note">
                  In questo periodo hai già speso {formatCurrency(usual.oneOffSpent)} fuori dal solito (regali, viaggi…): non si stimano.
                </p>
              )}
            </div>
          )}

          {((margin && !marginShort) || savings) && (
            <div className="spend-section">
              <h3 className="spend-caption">Fuori dallo spendibile</h3>
              <ul className="spend-ledger">
                {margin && !marginShort && (
                  <li>
                    <div className="spend-ledger-row">
                      <span>Margine su {joinNames(margin.accountNames)}</span>
                      <span className="spend-ledger-amount">{formatCurrency(margin.amount)}</span>
                    </div>
                    <p className="spend-ledger-meta">
                      il minimo previsto dopo gli addebiti, riserva per imprevisti
                      {margin.unassigned > 0 && <>; include {formatCurrency(margin.unassigned)} di uscite senza conto</>}
                    </p>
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
              {cover.length > 0 && (
                <p className="spend-note">
                  {uncoveredLeft > 0.5 ? 'Coprono solo una parte di quanto manca: ' : 'Bastano a coprire quanto manca: '}
                  {cover.map((c, i) => (
                    <span key={`${c.source}-${c.name}`}>
                      {i > 0 && ' e '}
                      {formatCurrency(c.amount)} {c.source === 'margin' ? 'dal margine su' : 'dai risparmi su'} {c.name}
                    </span>
                  ))}
                  {uncoveredLeft > 0.5 && <>; restano scoperti {formatCurrency(uncoveredLeft)}</>}.
                </p>
              )}
            </div>
          )}

          <div className="spend-section">
            <h3 className="spend-caption">Come si calcola</h3>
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
                <dt>− Spese abituali su questi conti</dt>
                <dd>{formatCurrency(rhythm.remaining)}</dd>
              </div>
              <div className="is-total">
                <dt>= Stima {withArticle('al', forecast.eveDate)}</dt>
                <dd className={forecast.atEve.withRhythm < 0 ? 'is-negative' : undefined}>{formatCurrency(forecast.atEve.withRhythm)}</dd>
              </div>
            </dl>
          </div>
        </div>
      </details>

      {simulating && <AffordModal onClose={() => setSimulating(false)} />}
    </section>
  );
}
