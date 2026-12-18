import { useEffect, useRef, useState } from 'react';
import BaseModal from '../layout/ModalBase';
import { InputDecimal } from '../layout/InputNumberDecimal';
import CategoryPicker from '../categories/CategoryPicker';
import AccountSelector from '../accounts/AccountSelector';
import FieldError from '../shared/FieldError';
import FormError from '../shared/FormError';
import { useForecast, useForecastSimulation } from '../../hooks/useAnalytics';
import { useAccounts } from '../../hooks/useAccounts';
import { useBudgets } from '../../hooks/useBudgets';
import { useCreatePlanned } from '../../hooks/usePlannedTransactions';
import { useFormatCurrency } from '../../hooks/useFormatCurrency';
import { useToast } from '../../contexts/ToastContext';
import { currencySymbol } from '../../utils/currency';
import { formatApiDay, withArticle } from '../../utils/date';
import { exceededBudgets, toLocalDateString } from '../../utils/budget';
import { apiError } from '../../utils/apiError';
import { CircleCheck, CircleAlert, TriangleAlert } from 'lucide-react';
import OverdueNotice from './OverdueNotice';
import { spendableAccounts } from '../../utils/accountRole';
import type { ForecastSimulation, ForecastSimulationInput } from '../../types';

const DEBOUNCE_MS = 400;
const DESCRIPTION_MAX = 100;

const SCOPE_NOTE: Record<ForecastSimulation['scope'], ((names: string) => string) | null> = {
  spendable: null,
  margin: (names) => `Paghi dal margine di ${names}, fuori dallo spendibile.`,
  savings: () => 'Usi i risparmi: tienili per gli imprevisti.',
};

const LIMIT_LABEL: Record<ForecastSimulation['scope'], string> = {
  spendable: 'Puoi spendere',
  margin: 'Margine',
  savings: 'Risparmi disponibili',
};

function Outcome({ result }: { result: ForecastSimulation }) {
  // Esito nuovo → in vista se è sotto il footer (scroll minimo, il focus resta dov'è).
  const outcomeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Mai mentre si scrive: con la tastiera aperta sposterebbe il campo fuori vista.
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(active.type))) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    outcomeRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [result]);

  const { formatCurrency } = useFormatCurrency();
  const { outcome, usualEstimable, highRisk, chargeAfterPayday, surplus, shortfall, blocking, maxSpend, accountIssue, limit, redDate, scope, scopeNames, otherShortfall } = result;
  const tone = outcome === 'no'
    ? 'is-danger'
    : outcome === 'yes_but' || highRisk || chargeAfterPayday || otherShortfall ? 'is-warn' : 'is-ok';
  const Icon = outcome === 'no' ? TriangleAlert : tone === 'is-ok' ? CircleCheck : CircleAlert;
  const money = (v: number) => (v > 0 ? formatCurrency(v) : '—');
  const day = (d: string | null) => (d ? formatApiDay(d) : '—');
  const onMargin = scope === 'margin';
  const onGroup = onMargin ? ' sul margine' : scope === 'savings' ? ' sui risparmi' : '';
  const title = outcome === 'yes'
    ? 'Sì, puoi'
    : outcome === 'no'
      ? 'No, meglio di no'
      : shortfall.before <= 0
        ? 'Puoi pagarla, ma dovrai stringere'
        : shortfall.after > shortfall.before
          ? 'Puoi pagarla, ma ti mette più in difficoltà'
          : 'Puoi pagarla, ma sei già in difficoltà';
  // Senza un conto da cui spostare, un avviso con la stessa cifra del messaggio sopra è un doppione.
  const shownAbove = outcome === 'no' ? blocking?.missing : shortfall.after;
  // otherShortfall non si ripete se lo stesso buco è già detto da blocking o accountIssue.
  const sameHole = (h: { date: string; amount: number }) =>
    !!otherShortfall && h.date === otherShortfall.date && Math.abs(h.amount - otherShortfall.amount) < 0.005;
  const showOther = otherShortfall
    && accountIssue?.name !== otherShortfall.name
    && !(blocking && sameHole({ date: blocking.date, amount: blocking.missing }));
  const showAccountIssue = accountIssue && (accountIssue.donor || Math.abs(accountIssue.amount - (shownAbove ?? 0)) > 0.005);
  const scopeNote = SCOPE_NOTE[scope]?.(scopeNames.join(', '));

  return (
    <div className="afford-outcome" ref={outcomeRef}>
      <p className={`spend-verdict ${tone}`}>
        <Icon size={16} aria-hidden="true" />
        <span>{title}</span>
      </p>
      {scopeNote && <p className="afford-note is-strong">{scopeNote}</p>}
      {outcome === 'yes' && (
        <>
          {surplus !== null && (
            <p className="afford-note">
              Anche con le spese abituali dovrebbero avanzarti circa {formatCurrency(surplus)}{onGroup}.
            </p>
          )}
          {!usualEstimable && <p className="afford-note">Ho controllato solo gli impegni: non ci sono abbastanza spese per stimare quelle abituali.</p>}
          {highRisk && <p className="afford-note">In un periodo più caro del solito andresti sotto.</p>}
        </>
      )}
      {outcome === 'yes_but' && (
        <p className="afford-note">
          {/* Con un altro gruppo scoperto "impegni coperti" sarebbe falso: lo dice la riga sotto. */}
          {!otherShortfall && 'Gli impegni restano coperti.'}
          {shortfall.after > 0 && ` Per arrivare allo stipendio dovrai spendere circa ${formatCurrency(shortfall.after)} meno del solito.`}
        </p>
      )}
      {outcome === 'no' && (
        <p className="afford-note">
          {blocking && `A partire ${withArticle('dal', blocking.date)}${blocking.label ? `, con «${blocking.label}»,` : ''} mancherebbero fino a ${formatCurrency(blocking.missing)}. `}
          Dopo gli impegni puoi spendere al massimo {formatCurrency(maxSpend)}{onMargin ? ' dal margine' : scope === 'savings' ? ' dai risparmi' : ''}.
        </p>
      )}
      {showOther && (
        <p className="afford-note is-warn">
          {otherShortfall.kind === 'usual'
            ? `Questi soldi possono servire per le spese abituali: su ${otherShortfall.name} mancano ${formatCurrency(otherShortfall.amount)} ${withArticle('dal', otherShortfall.date)}.`
            : `${otherShortfall.name} va sotto di ${formatCurrency(otherShortfall.amount)} ${withArticle('dal', otherShortfall.date)}: coprilo prima.`}
        </p>
      )}
      {chargeAfterPayday && (
        <p className="afford-note">Con la carta l'addebito cade {withArticle('il', chargeAfterPayday)}, dopo lo stipendio: peserà sul prossimo periodo.</p>
      )}
      {showAccountIssue && (
        <p className={`afford-note ${outcome === 'no' ? 'is-danger' : 'is-warn'}`}>
          {accountIssue.name} andrebbe sotto {withArticle('dal', accountIssue.date)}, fino a {formatCurrency(accountIssue.amount)}.
          {accountIssue.donor && ` Sposta almeno ${formatCurrency(accountIssue.amount)} da ${accountIssue.donor.name} oppure paga con un altro conto.`}
        </p>
      )}

      <table className="afford-table">
        <thead>
          <tr>
            <td />
            <th scope="col">Senza</th>
            <th scope="col">Con la spesa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{LIMIT_LABEL[scope]} fino {withArticle('al', limit.until)}</th>
            <td>{formatCurrency(limit.before)}</td>
            <td className={limit.after < 0 ? 'is-negative' : undefined}>{formatCurrency(limit.after)}</td>
          </tr>
          {usualEstimable && (
            <>
              <tr>
                <th scope="row">{onMargin ? 'Manca sul margine' : 'Ti mancano'}</th>
                <td>{money(shortfall.before)}</td>
                <td>{money(shortfall.after)}</td>
              </tr>
              <tr>
                <th scope="row">{onMargin ? 'Margine sotto zero dal' : 'Soldi finiti intorno al'}</th>
                <td>{day(redDate.before)}</td>
                <td>{day(redDate.after)}</td>
              </tr>
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * "Posso permettermelo?": simula una spesa (non salva nulla) e, se si vuole, la
 * aggiunge alle pianificate. Montare solo quando è aperta: i campi ripartono da zero.
 */
export default function AffordModal({ onClose }: { onClose: () => void }) {
  const { formatCurrency, currency } = useFormatCurrency();
  const { data: forecast, isError: forecastError } = useForecast();
  const accountsQuery = useAccounts();
  const { budgets, categories } = useBudgets();
  const createPlanned = useCreatePlanned();
  const toast = useToast();
  const today = toLocalDateString();

  const [form, setForm] = useState({
    amount: 0,
    categoryId: '',
    date: today,
    accountId: '',
    description: '',
    replacesUsual: false,
  });

  const accounts = (accountsQuery.data ?? []).filter((a) => !a.archivedAt);
  // Si parte dallo spendibile: il principale se ne fa parte, poi il primo conto
  // "Spese quotidiane", poi il principale, poi un conto bancario (non una carta).
  const spendableIds = new Set(forecast ? spendableAccounts(forecast).map((a) => a.id) : []);
  const fallbackAccount = accounts.find((a) => a.isDefault && spendableIds.has(a.id))
    ?? accounts.find((a) => a.type === 'BANK' && a.role === 'SPENDING')
    ?? accounts.find((a) => a.isDefault)
    ?? accounts.find((a) => a.type === 'BANK' && a.role !== 'SHARED')
    ?? accounts[0];
  const accountId = form.accountId || fallbackAccount?.id || '';
  const lastDay = forecast?.stages[forecast.stages.length - 1]?.until;
  // Testata riferita allo spendibile; se la prima cifra vale solo oggi, accanto c'è la successiva.
  const headStage = forecast?.stages[0];
  const headLater = headStage?.until === today ? forecast?.stages[1] : undefined;
  const dateError = !form.date
    ? 'Inserisci una data'
    : form.date < today
      ? 'La data non può essere precedente a oggi'
      : lastDay && form.date > lastDay ? 'Oltre lo stipendio non è ancora stimabile' : undefined;

  // Dati completi → parametri della simulazione (e della pianificata).
  const params: ForecastSimulationInput | null =
    form.amount > 0 && form.categoryId && lastDay && !dateError && accountsQuery.isSuccess
      ? {
          amount: form.amount,
          categoryId: form.categoryId,
          date: form.date,
          ...(accountId ? { accountId } : {}),
          ...(form.replacesUsual ? { replacesUsual: true } : {}),
        }
      : null;

  const key = JSON.stringify(params);
  const [settledKey, setSettledKey] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setSettledKey(key), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [key]);
  const settled = JSON.parse(settledKey) as ForecastSimulationInput | null;
  const simulation = useForecastSimulation(settled);
  const calculating = key !== settledKey || simulation.isFetching;
  // Durante il ricalcolo resta il dato precedente della stessa categoria (vedi hook).
  const usual = settled?.categoryId === form.categoryId ? simulation.data : undefined;

  const category = categories.find((c) => c.id === form.categoryId);
  const overBudgets = params && category ? exceededBudgets(budgets, category, form.date, form.amount) : [];

  const addToPlanned = async () => {
    if (!params) return;
    try {
      await createPlanned.mutateAsync({
        type: 'EXPENSE',
        amount: params.amount,
        categoryId: params.categoryId,
        accountId: params.accountId,
        plannedDate: params.date,
        description: form.description.trim() || category?.name || 'Spesa pianificata',
      });
      toast.success('Aggiunta alle pianificate');
      onClose();
    } catch (error) {
      toast.error(apiError(error, 'Errore nel salvataggio. Riprova.'));
    }
  };

  return (
    <BaseModal isOpen title="Posso permettermelo?" onClose={onClose}>
      {/* Invio non deve salvare nulla: la pianificata si crea solo dal suo bottone. */}
      <form className="modal-form" onSubmit={(e) => e.preventDefault()}>
        {headStage && (
          <p className="afford-head">
            Hai <strong>{formatCurrency(headStage.amount)}</strong> {headLater ? 'oggi' : `fino ${withArticle('al', headStage.until)}`}
            {headLater && <>, <strong>{formatCurrency(headLater.amount)}</strong> con le entrate previste fino {withArticle('al', headLater.until)}</>}
          </p>
        )}
        {forecastError && <FormError message="Errore nel calcolo della stima. Riprova più tardi." />}

        <InputDecimal
          setFormData={setForm}
          formData={form}
          label="Importo"
          hero
          live
          currency={currencySymbol(currency)}
          placeholder="0,00"
          required
        />

        <CategoryPicker
          categories={categories}
          type="EXPENSE"
          value={form.categoryId}
          // La spunta "sostituisce le solite uscite" riguarda la categoria scelta.
          onChange={(categoryId) => setForm((f) => ({ ...f, categoryId, replacesUsual: false }))}
          required
        />

        <div className="modal-form-row">
          {accounts.length > 0 && (
            <AccountSelector
              accounts={accounts}
              value={accountId}
              onChange={(id) => setForm((f) => ({ ...f, accountId: id }))}
            />
          )}
          <div className="form-group">
            <label className="form-label form-label-required" htmlFor="afford-date">Data</label>
            <input
              id="afford-date"
              type="date"
              className="form-input"
              min={today}
              max={lastDay}
              value={form.date}
              onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
              aria-invalid={!!dateError || undefined}
              aria-describedby={dateError ? 'afford-date-err' : undefined}
            />
            <FieldError id="afford-date-err" message={dateError} />
          </div>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="afford-description">Descrizione (facoltativa)</label>
          <input
            id="afford-description"
            type="text"
            className="form-input"
            maxLength={DESCRIPTION_MAX}
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </div>

        <div className="afford-result" aria-live="polite">
          <OverdueNotice />
          {params && (calculating ? (
            <p className="afford-calculating">Calcolo…</p>
          ) : simulation.isError ? (
            <FormError message={apiError(simulation.error, 'Errore nel calcolo. Riprova.')} />
          ) : simulation.data && (
            <Outcome result={simulation.data} />
          ))}
          {overBudgets.map((b) => (
            <p key={b.id} className="afford-note is-warn">
              Se la paghi come spesa normale, superi il budget {b.name} di {formatCurrency(b.over)}.
            </p>
          ))}
        </div>

        {usual && usual.usualInCategory > 0 && (
          <div className="afford-usual">
            <p>
              Fino {withArticle('al', usual.eveDate)} ti restano circa {formatCurrency(usual.usualInCategory)} di spese abituali in {usual.usualGroupName}.
            </p>
            <label className="form-checkbox-row">
              <input
                type="checkbox"
                checked={form.replacesUsual}
                onChange={(e) => setForm((f) => ({ ...f, replacesUsual: e.target.checked }))}
              />
              La spesa sostituisce le mie solite uscite
            </label>
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="btn btn-ghost btn-md btn-cancel" onClick={onClose}>
            Chiudi
          </button>
          <button
            type="button"
            className="btn btn-primary btn-md"
            disabled={!params || createPlanned.isPending}
            onClick={addToPlanned}
          >
            {createPlanned.isPending ? 'Salvataggio...' : 'Aggiungi alle pianificate'}
          </button>
        </div>
      </form>
    </BaseModal>
  );
}
