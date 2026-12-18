import { describe, it, expect } from 'vitest';
import { sharedIdsOf } from '../../utils/balance';
import { budgetLines, type BudgetLine } from '../../utils/budgetSpent';

const accounts = [
  { id: 'intesa', type: 'BANK', role: 'INCOME_BILLS', linkedAccountId: null },
  { id: 'poste', type: 'BANK', role: 'SPENDING', linkedAccountId: null },
  { id: 'ing', type: 'BANK', role: 'SHARED', linkedAccountId: null },
  { id: 'conad', type: 'CREDIT_CARD', role: 'INCOME_BILLS', linkedAccountId: 'ing' },
  { id: 'visa', type: 'CREDIT_CARD', role: 'INCOME_BILLS', linkedAccountId: 'intesa' },
];

const line = (accountId: string | null, amount: number): BudgetLine => ({
  date: new Date(2026, 11, 17), amount, accountId, categoryId: 'food', kind: 'variable',
});
const lines = [line('poste', 10), line('conad', 30), line('visa', 5), line(null, 2), line('ing', 7)];

describe('conti cointestati', () => {
  it('cointestato + sue carte sono shared, gli altri no', () => {
    expect([...sharedIdsOf(accounts)].sort()).toEqual(['conad', 'ing']);
  });

  it('budget personale: tutto tranne cointestati e loro carte', () => {
    const got = budgetLines({ lines, accounts }, { accountId: null });
    expect(got.map((l) => l.amount)).toEqual([10, 5, 2]);
  });

  it('budget di un conto: solo quel conto e le sue carte', () => {
    const got = budgetLines({ lines, accounts }, { accountId: 'ing' });
    expect(got.map((l) => l.amount)).toEqual([30, 7]);
  });

  it('senza cointestati non cambia nulla', () => {
    const plain = accounts.filter((a) => a.role !== 'SHARED');
    expect(budgetLines({ lines, accounts: plain }, { accountId: null })).toHaveLength(lines.length);
  });
});
