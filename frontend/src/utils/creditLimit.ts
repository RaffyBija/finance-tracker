import type { Account } from '../types';

// Utilizzo del limite di una carta. Limite mensile: debito del ciclo aperto.
// Limite settimanale (es. ConadCard): speso da lunedì a domenica.
export function limitUsage(card: Pick<Account, 'balance' | 'creditLimit' | 'creditLimitPeriod' | 'weekSpent'>) {
  const weekly = card.creditLimitPeriod === 'WEEKLY';
  const used = weekly ? Math.max(card.weekSpent ?? 0, 0) : Math.abs(card.balance);
  const pct = card.creditLimit ? (used / card.creditLimit) * 100 : 0;
  return { used, pct, label: weekly ? 'questa settimana' : 'del limite' };
}
