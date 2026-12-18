import type { AccountRole, Forecast, ForecastAccount } from '../types';

export const ACCOUNT_ROLES: { value: AccountRole; label: string; help: string }[] = [
  {
    value: 'INCOME_BILLS',
    label: 'Entrate e addebiti',
    help: 'Riceve lo stipendio e paga bollette, rate e carte. Quello che resta dopo gli addebiti è il tuo margine.',
  },
  {
    value: 'SPENDING',
    label: 'Spese quotidiane',
    help: 'Il conto (o i contanti) con cui spendi ogni giorno. Il suo saldo è quello che puoi spendere.',
  },
  {
    value: 'SAVINGS',
    label: 'Risparmio',
    help: 'Soldi messi da parte. Non vengono contati in quello che puoi spendere.',
  },
  {
    value: 'SHARED',
    label: 'Cointestato',
    help: 'Conto in comune (es. con il partner). Saldo, entrate e spese non sono tuoi: conta solo quanto ci versi con i giroconti. Le sue carte lo seguono.',
  },
];

export const roleLabel = (role: AccountRole): string =>
  ACCOUNT_ROLES.find((r) => r.value === role)?.label ?? ACCOUNT_ROLES[0].label;

// Conti che compongono lo spendibile, con le stesse regole del backend:
// split → "Spese quotidiane"; single → "Entrate e addebiti"; senza conti non di
// risparmio → tutti.
export function spendableAccounts(forecast: Pick<Forecast, 'mode' | 'accounts'>): ForecastAccount[] {
  const want: AccountRole = forecast.mode === 'split' ? 'SPENDING' : 'INCOME_BILLS';
  const group = forecast.accounts.filter((a) => a.role === want);
  return group.length > 0 ? group : forecast.accounts;
}
