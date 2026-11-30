import { useEffect, useState } from 'react';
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
import OverdueNotice from './OverdueNotice';
import type { ForecastSimulation, ForecastSimulationInput } from '../../types';

const DEBOUNCE_MS = 400;
const DESCRIPTION_MAX = 100;

function Outcome({ result }: { result: ForecastSimulation }) {
  const { formatCurrency } = useFormatCurrency();
  const { outcome, usualEstimable, highRisk, chargeAfterPayday, surplus, shortfall, blocking, maxSpend, accountIssue, limit, redDate } = result;
  const tone = outcome === 'no'
    ? 'is-danger'
    : outcome === 'yes_but' || highRisk || chargeAfterPayday ? 'is-warn' : 'is-ok';
  const money = (v: number) => (v > 0 ? formatCurrency(v) : '—');
  const day = (d: string | null) => (d ? formatApiDay(d) : '—');
  const title = shortfall.before <= 0
    ? 'Puoi pagarla, ma dovrai stringere'
    : shortfall.after > shortfall.before
      ? 'Puoi pagarla, ma ti mette più in difficoltà'
      : 'Puoi pagarla, ma sei già in difficoltà';
  // Senza un conto da cui spostare, un avviso con la stessa cifra del messaggio sopra è un doppione.
  const shownAbove = outcome === 'no' ? blocking?.missing : shortfall.after;
  const showAccountIssue = accountIssue && (accountIssue.donor || Math.abs(accountIssue.amount - (shownAbove ?? 0)) > 0.005);

  return (
    <>
      <div className={`forecast-banner ${tone}`}>
        {outcome === 'yes' && (
          <>
            <p>
              <strong>Sì, puoi.</strong>
              {surplus !== null && ` Anche con le spese abituali dovrebbero avanzarti circa ${formatCurrency(surplus)}.`}
              {!usualEstimable && ' Ho controllato solo gli impegni: non ci sono abbastanza spese per stimare quelle abituali.'}
            </p>
            {highRisk && <p>In un periodo più caro del solito andresti sotto.</p>}
          </>
        )}
        {outcome === 'yes_but' && (
          <>
            <p><strong>{title}</strong></p>
            <p>
              Gli impegni restano coperti.
              {shortfall.after > 0 && ` Per arrivare allo stipendio dovrai spendere circa ${formatCurrency(shortfall.after)} meno del solito.`}
            </p>
          </>
        )}
        {outcome === 'no' && (
          <>
            <p><strong>No, meglio di no.</strong></p>
            <p>
              {blocking && `A partire ${withArticle('dal', blocking.date)}${blocking.label ? `, con «${blocking.label}»,` : ''} mancherebbero fino a ${formatCurrency(blocking.missing)}. `}
              Dopo gli impegni puoi spendere al massimo {formatCurrency(maxSpend)}.
            </p>
          </>
        )}
        {chargeAfterPayday && (
          <p>Con la carta l'addebito cade {withArticle('il', chargeAfterPayday)}, dopo lo stipendio: peserà sul prossimo periodo.</p>
        )}
      </div>

      {showAccountIssue && (
        <p className={`forecast-banner ${outcome === 'no' ? 'is-danger' : 'is-warn'}`}>
          «{accountIssue.name}» andrebbe sotto {withArticle('dal', accountIssue.date)}, fino a {formatCurrency(accountIssue.amount)}.
          {accountIssue.donor && ` Sposta almeno ${formatCurrency(accountIssue.amount)} da «${accountIssue.donor.name}» oppure paga con un altro conto.`}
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
            <th scope="row">Puoi spendere fino {withArticle('al', limit.until)}</th>
            <td>{formatCurrency(limit.before)}</td>
            <td>{formatCurrency(limit.after)}</td>
          </tr>
          {usualEstimable && (
            <>
              <tr>
                <th scope="row">Ti mancano</th>
                <td>{money(shortfall.before)}</td>
                <td>{money(shortfall.after)}</td>
              </tr>
              <tr>
                <th scope="row">Soldi finiti intorno al</th>
                <td>{day(redDate.before)}</td>
                <td>{day(redDate.after)}</td>
              </tr>
            </>
          )}
        </tbody>
      </table>
    </>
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
  // Senza un conto principale si parte da un conto bancario, non da una carta.
  const fallbackAccount = accounts.find((a) => a.isDefault) ?? accounts.find((a) => a.type === 'BANK') ?? accounts[0];
  const accountId = form.accountId || fallbackAccount?.id || '';
  const lastDay = forecast?.stages[forecast.stages.length - 1]?.until;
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
        {forecast && (
          <p className="afford-head">
            Hai <strong>{formatCurrency(forecast.stages[0].amount)}</strong> fino {withArticle('al', forecast.stages[0].until)}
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
            <p key={b.id} className="forecast-banner is-warn">
              Se la paghi come spesa normale, superi il budget {b.name} di {formatCurrency(b.over)}.
            </p>
          ))}
        </div>

        {usual && usual.usualInCategory > 0 && (
          <div className="afford-usual">
            <p>
              Di solito spendi circa {formatCurrency(usual.usualInCategory)} in {category?.name} fino {withArticle('al', usual.eveDate)}.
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
