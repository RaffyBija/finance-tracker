import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import prisma from '../../utils/prisma';
import { getAccountsWithBalances, getLiquidBalance } from '../../utils/balance';
import { loadPayPeriod } from '../../utils/payPeriod';
import { loadSpendingRhythm } from '../../utils/spendingRhythm';
import { getForecast, simulateForecast } from '../../controllers/analytics.controller';

// Calcolo vero (proiezione, addebiti carta, serie, tappe): si mockano solo DB e
// i loader di saldo, periodo di paga e ritmo.
vi.mock('../../utils/prisma', () => ({
  default: {
    recurringTransaction: { findMany: vi.fn() },
    plannedTransaction: { findMany: vi.fn() },
    category: { findFirst: vi.fn(), findMany: vi.fn() },
    account: { findMany: vi.fn() },
  },
}));
vi.mock('../../utils/balance', async (orig) => ({
  ...(await orig<typeof import('../../utils/balance')>()),
  getAccountsWithBalances: vi.fn(),
  getLiquidBalance: vi.fn(),
}));
vi.mock('../../utils/payPeriod', async (orig) => ({
  ...(await orig<typeof import('../../utils/payPeriod')>()),
  loadPayPeriod: vi.fn(),
}));
vi.mock('../../utils/spendingRhythm', async (orig) => ({
  ...(await orig<typeof import('../../utils/spendingRhythm')>()),
  loadSpendingRhythm: vi.fn(),
}));
vi.mock('../../utils/analyticsCache', () => ({
  analyticsCache: { get: vi.fn(), set: vi.fn(), keys: { forecast: () => 'k' } },
}));

const p: any = prisma;
const mocked = (f: unknown) => f as ReturnType<typeof vi.fn>;

// Oggi 10/11/2026, stipendio il 30/11 → range 10..29/11, 19 giorni futuri.
const NOW = new Date(2026, 10, 10, 10);
const bank = (id: string, balance: number) => ({ id, type: 'BANK', openingBalance: balance, billingDay: null, closingDay: null, linkedAccountId: null, balance, archived: false });
const card = { id: 'C', type: 'CREDIT_CARD', openingBalance: 0, billingDay: 5, closingDay: 25, linkedAccountId: 'A', balance: 0, archived: false };
const planned = (accountId: string, d: number, amount: number, description: string) =>
  ({ id: description, accountId, amount, type: 'EXPENSE', description, plannedDate: new Date(2026, 10, d), ccAccountId: null, categoryId: null });

let plannedRows: ReturnType<typeof planned>[];

function setup(accounts: object[], rhythm: Partial<{ basis: string; dailyRate: number; high: number }> = {}) {
  mocked(getAccountsWithBalances).mockResolvedValue(accounts);
  mocked(getLiquidBalance).mockResolvedValue(accounts.filter((a: any) => a.type === 'BANK').reduce((s, a: any) => s + a.balance, 0));
  mocked(loadSpendingRhythm).mockResolvedValue({
    basis: 'periods', dailyRate: 5, low: 3, high: 7, periods: [], current: { start: '2026-10-30', days: 12, spent: 60, rate: 5 },
    shareByAccount: { A: 1 }, topCategories: [], categoryDaily: { food: 5 }, ...rhythm,
  });
}

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

async function simulate(body: object) {
  const res = mockRes();
  await simulateForecast({ userId: 'u1', body } as any, res);
  return res;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  plannedRows = [planned('A', 20, 800, 'Affitto')];
  mocked(loadPayPeriod).mockResolvedValue({
    configured: true, start: new Date(2026, 9, 30), nextPayday: new Date(2026, 10, 30), source: 'payday', completedPeriods: [],
  });
  p.recurringTransaction.findMany.mockResolvedValue([]);
  p.plannedTransaction.findMany.mockImplementation(async ({ where }: any) =>
    plannedRows.filter((r) => {
      const acc = where.accountId;
      if (where.NOT && r.accountId === null && (r.ccAccountId ?? null) === null) return false;
      if (acc === undefined) return true;
      if (acc === null) return r.accountId === null;
      if (acc.in) return acc.in.includes(r.accountId);
      return r.accountId !== null; // { not: null }
    }));
  p.category.findFirst.mockResolvedValue({ id: 'food', name: 'Spesa' });
  p.category.findMany.mockResolvedValue([]);
  p.account.findMany.mockResolvedValue([{ id: 'A', name: 'Intesa' }, { id: 'B', name: 'PostePay' }]);
  setup([bank('A', 1000)]);
});

afterEach(() => vi.useRealTimers());

const base = { categoryId: 'food', date: '2026-11-15', accountId: 'A' };

describe('simulateForecast — esiti', () => {
  it('yes: impegni e spese abituali coperti', async () => {
    const res = await simulate({ ...base, amount: 50 });
    expect(res.json.mock.calls[0][0]).toMatchObject({
      outcome: 'yes', reason: null, usualEstimable: true, highRisk: false, chargeAfterPayday: null, eveDate: '2026-11-29',
      limit: { until: '2026-11-29', before: 200, after: 150 },
      shortfall: { before: 0, after: 0 }, redDate: { before: null, after: null },
      surplus: 55, blocking: null, maxSpend: 200, accountIssue: null, usualInCategory: 95,
    });
  });

  it('yes_but: impegni coperti, spese abituali no', async () => {
    const out = (await simulate({ ...base, amount: 150 })).json.mock.calls[0][0];
    expect(out).toMatchObject({ outcome: 'yes_but', reason: null, surplus: null, shortfall: { before: 0, after: 45 } });
    expect(out.redDate.after).not.toBeNull();
  });

  it('no/commitments: blocca l\'impegno più grande del giorno', async () => {
    const out = (await simulate({ ...base, amount: 300 })).json.mock.calls[0][0];
    expect(out).toMatchObject({
      outcome: 'no', reason: 'commitments', maxSpend: 200,
      blocking: { date: '2026-11-20', label: 'Affitto', missing: 100 },
    });
  });

  it('replacesUsual toglie la spesa abituale della categoria dallo scenario "dopo"', async () => {
    const out = (await simulate({ ...base, amount: 150, replacesUsual: true })).json.mock.calls[0][0];
    expect(out).toMatchObject({ outcome: 'yes', surplus: 50, shortfall: { before: 0, after: 0 } });
  });

  it('carta con addebito dopo lo stipendio', async () => {
    setup([bank('A', 1000), card]);
    const out = (await simulate({ ...base, amount: 300, accountId: 'C' })).json.mock.calls[0][0];
    expect(out).toMatchObject({ outcome: 'yes', chargeAfterPayday: '2026-12-05', limit: { before: 200, after: 200 } });
  });

  it('no/account: il conto pagante va sotto anche se la liquidità totale regge', async () => {
    setup([bank('A', 1000), bank('B', 300)]);
    const out = (await simulate({ ...base, amount: 300 })).json.mock.calls[0][0];
    expect(out).toMatchObject({
      outcome: 'no', reason: 'account',
      blocking: { date: '2026-11-20', label: 'Affitto', missing: 100 },
      accountIssue: { accountId: 'A', name: 'Intesa', date: '2026-11-20', amount: 100, donor: { id: 'B', name: 'PostePay' } },
      maxSpend: 200,
    });
  });

  it('limit include il conto pagante (A 100, B 1000, spesa 400 su A)', async () => {
    plannedRows = [];
    setup([bank('A', 100), bank('B', 1000)]);
    const out = (await simulate({ ...base, amount: 400 })).json.mock.calls[0][0];
    expect(out).toMatchObject({
      outcome: 'no', reason: 'account', maxSpend: 100,
      limit: { until: '2026-11-29', before: 100, after: 0 },
      accountIssue: { accountId: 'A', amount: 300, date: '2026-11-15', donor: { id: 'B', name: 'PostePay' } },
    });
  });

  it('accountIssue anche quando va sotto pure la liquidità totale', async () => {
    plannedRows = [];
    setup([bank('A', 100), bank('B', 50)]);
    const out = (await simulate({ ...base, amount: 400 })).json.mock.calls[0][0];
    expect(out).toMatchObject({
      outcome: 'no', reason: 'commitments',
      blocking: { date: '2026-11-15', missing: 250 },
      accountIssue: { accountId: 'A', amount: 300, donor: null },
    });
  });

  it('yes_but: accountIssue dal conto pagante anche se la globale con ritmo è negativa', async () => {
    plannedRows = [];
    setup([bank('A', 200), bank('B', 0)]);
    const out = (await simulate({ ...base, amount: 150 })).json.mock.calls[0][0];
    expect(out).toMatchObject({ outcome: 'yes_but', accountIssue: { accountId: 'A', amount: 45, donor: null } });
  });

  it('highRisk considera il ritmo alto del conto pagante', async () => {
    plannedRows = [];
    setup([bank('A', 300), bank('B', 1000)]);
    const out = (await simulate({ ...base, amount: 180 })).json.mock.calls[0][0];
    expect(out).toMatchObject({ outcome: 'yes', highRisk: true, accountIssue: null });
  });

  it('senza storico: usualEstimable false, si guardano solo gli impegni', async () => {
    setup([bank('A', 1000)], { basis: 'none', dailyRate: 0, high: 0 });
    const out = (await simulate({ ...base, amount: 150 })).json.mock.calls[0][0];
    expect(out).toMatchObject({ outcome: 'yes', usualEstimable: false, surplus: null, highRisk: false });
  });
});

describe('simulateForecast — validazioni', () => {
  const bad = async (body: object, error: string) => {
    const res = await simulate(body);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error });
  };

  it('importo', async () => {
    await bad({ ...base, amount: -1 }, 'Importo non valido');
    await bad({ ...base, amount: '10' }, 'Importo non valido');
    await bad({ ...base, amount: Infinity }, 'Importo non valido');
    await bad({ ...base, amount: 1e9 }, 'Importo non valido');
  });

  it('data', async () => {
    await bad({ ...base, amount: 10, date: '2026-02-30' }, 'Data non valida');
    await bad({ ...base, amount: 10, date: 20261115 }, 'Data non valida');
    await bad({ ...base, amount: 10, date: '2026-11-09' }, 'La data non può essere nel passato');
    await bad({ ...base, amount: 10, date: '2026-11-30' }, 'Oltre lo stipendio non è ancora stimabile');
  });

  it('categoria e conto', async () => {
    await bad({ ...base, amount: 10, categoryId: 5 }, 'Seleziona una categoria');
    p.category.findFirst.mockResolvedValueOnce(null);
    await bad({ ...base, amount: 10 }, 'Categoria non valida');
    await bad({ ...base, amount: 10, accountId: undefined }, 'Seleziona un conto');
    await bad({ ...base, amount: 10, accountId: 'X' }, 'Conto non valido');
    setup([{ ...bank('A', 1000), archived: true }, bank('B', 10)]);
    await bad({ ...base, amount: 10 }, 'Conto non valido');
    await bad({ ...base, amount: 10, replacesUsual: 'yes' }, 'Valore non valido');
  });
});

describe('getForecast', () => {
  it('tappe, verdetto, recuperabili; campi rimossi assenti', async () => {
    p.category.findMany.mockResolvedValue([{ id: 'food', name: 'Spesa', icon: null, color: null, parentId: null, nature: 'DISCRETIONARY' }]);
    const res = mockRes();
    await getForecast({ userId: 'u1' } as any, res);
    const out = res.json.mock.calls[0][0];
    expect(out).toMatchObject({
      eveDate: '2026-11-29', daysRemaining: 19, currentBalance: 1000,
      known: { income: 0, expenses: 800 },
      rhythm: { remaining: 95 },
      atEve: { standard: 200, withRhythm: 105 },
      stages: [{ until: '2026-11-29', amount: 200 }],
      verdict: { state: 'ok', shortfall: 0, redDate: null, surplus: 105, blockingLabel: null },
      accountAlerts: [],
    });
    for (const k of ['spendablePerDay', 'lowest']) expect(out).not.toHaveProperty(k);
    // Un solo conto INCOME_BILLS: modalità single, niente margine né risparmi.
    expect(out).toMatchObject({
      mode: 'single',
      accounts: [{ id: 'A', name: 'Intesa', color: null, role: 'INCOME_BILLS', balance: 1000 }],
      margin: null, savings: null, cover: [], unassigned: [],
    });
    expect(out.atEve).not.toHaveProperty('low');
  });

  it('alert per conto con donatore', async () => {
    setup([bank('A', 1000), bank('B', 300)]);
    plannedRows.push(planned('A', 12, 300, 'Assicurazione'));
    const res = mockRes();
    await getForecast({ userId: 'u1' } as any, res);
    expect(res.json.mock.calls[0][0].accountAlerts).toEqual([
      { id: 'A', name: 'Intesa', severity: 'commitments', date: '2026-11-20', amount: 100, donor: { id: 'B', name: 'PostePay' } },
    ]);
  });
});

// ── Uso del conto: il caso reale ─────────────────────────────────────────────
//   Intesa (entrate e addebiti) 597,30 · PostePay 424,25 e Contanti 3,80 (spese
//   quotidiane, +80 oggi su Contanti) · Salvadanaio (risparmio) 300.
//   Su Intesa: 99,25 oggi, 114,37 il 15, addebito carta 271,39 il 20, rata 199 oggi (addebito diretto).
describe('Uso del conto — caso reale', () => {
  const row = (accountId: string | null, d: number, amount: number, description: string, extra: object = {}) =>
    ({ ...planned(accountId as string, d, amount, description), ...extra });

  beforeEach(() => {
    plannedRows = [
      row('I', 10, 99.25, 'Finanziamento'),
      row('I', 15, 114.37, 'Ricorrenti'),
      row('I', 20, 271.39, 'Addebito carta', { ccAccountId: 'X' }),
      row('I', 10, 199, 'Rata'),
      row('K', 10, 80, 'Rimborso', { type: 'INCOME' }),
    ];
    p.account.findMany.mockResolvedValue([
      { id: 'I', name: 'Intesa', color: '#0d9488', role: 'INCOME_BILLS' },
      { id: 'P', name: 'PostePay', color: null, role: 'SPENDING' },
      { id: 'K', name: 'Contanti', color: null, role: 'SPENDING' },
      { id: 'S', name: 'Salvadanaio', color: null, role: 'SAVINGS' },
      { id: 'Z', name: 'Carta Z', color: null, role: 'INCOME_BILLS' },
    ]);
    setup(
      [bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 300)],
      { basis: 'none', dailyRate: 0, high: 0, shareByAccount: {} },
    );
  });

  const forecast = async () => {
    const res = mockRes();
    await getForecast({ userId: 'u1' } as any, res);
    return res.json.mock.calls[0][0];
  };

  it('spendibile 428,05 oggi → 508,05, margine Intesa −86,71, Salvadanaio escluso', async () => {
    const out = await forecast();
    expect(out).toMatchObject({
      mode: 'split',
      currentBalance: 428.05,
      known: { income: 80, expenses: 0 },
      stages: [{ until: '2026-11-10', amount: 428.05 }, { until: '2026-11-29', amount: 508.05 }],
      margin: {
        amount: -86.71, accountNames: ['Intesa'], unassigned: 0, date: '2026-11-20',
        donor: { id: 'S', name: 'Salvadanaio' },
      },
      savings: { amount: 300, accountNames: ['Salvadanaio'] },
      cover: [],
      unassigned: [],
      manual: [],
      accountAlerts: [], // Intesa è l'unico conto bills: la rappresenta il margine
    });
    expect(out.accounts.map((a: any) => [a.id, a.role, a.balance])).toEqual([
      ['I', 'INCOME_BILLS', 597.3], ['P', 'SPENDING', 424.25], ['K', 'SPENDING', 3.8], ['S', 'SAVINGS', 300],
    ]);
  });

  it('cover: prima il margine (se positivo), poi i risparmi', async () => {
    plannedRows = plannedRows.filter((r) => r.description !== 'Rata'); // margine 112,29
    setup(
      [bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 300)],
      { basis: 'periods', dailyRate: 40, high: 50, shareByAccount: { P: 1 } },
    );
    const out = await forecast();
    // 19 giorni × 40 = 760 su PostePay → manca 251,95 a fine periodo
    expect(out.verdict).toMatchObject({ state: 'risk', shortfall: 251.95 });
    expect(out.margin).toMatchObject({ amount: 112.29, unassigned: 0, date: null, donor: null });
    expect(out.cover).toEqual([
      { source: 'margin', name: 'Intesa', amount: 112.29 },
      { source: 'savings', name: 'Salvadanaio', amount: 139.66 },
    ]);
  });

  it('cover salta il margine negativo', async () => {
    setup(
      [bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 300)],
      { basis: 'periods', dailyRate: 30, high: 40, shareByAccount: { P: 1 } },
    );
    const out = await forecast();
    expect(out.verdict).toMatchObject({ state: 'risk', shortfall: 61.95 });
    expect(out.cover).toEqual([{ source: 'savings', name: 'Salvadanaio', amount: 61.95 }]);
  });

  it('senza conti SPENDING: single, tutto pesa sullo spendibile', async () => {
    p.account.findMany.mockResolvedValue([{ id: 'I', name: 'Intesa', color: null, role: 'INCOME_BILLS' }]);
    setup([bank('I', 597.3)], { basis: 'none', dailyRate: 0, high: 0, shareByAccount: {} });
    const out = await forecast();
    expect(out).toMatchObject({
      mode: 'single', margin: null, savings: null, currentBalance: 597.3,
      known: { income: 0, expenses: 684.01 },
      stages: [{ until: '2026-11-29', amount: 0 }],
      verdict: { state: 'uncovered', shortfall: 86.71, redDate: '2026-11-20' },
      unassigned: [],
    });
  });

  it('rata a pagamento manuale (senza conto): come un sospeso, fuori dalle stime e solo elencata', async () => {
    plannedRows = plannedRows.map((r) => (r.description === 'Rata' ? { ...r, accountId: null } : r));
    const out = await forecast();
    expect(out.margin).toMatchObject({ amount: 112.29, unassigned: 0, date: null });
    expect(out.unassigned).toEqual([]);
    expect(out.manual).toEqual([{ label: 'Rata', amount: 199, date: '2026-11-10' }]);
  });

  it('addebito di una carta non collegata (senza conto, con carta): resta contato, non è manuale', async () => {
    plannedRows = plannedRows.map((r) => (r.description === 'Rata' ? { ...r, accountId: null, ccAccountId: 'Z' } : r));
    const out = await forecast();
    expect(out.margin).toMatchObject({ amount: -86.71, unassigned: 199 });
    expect(out.unassigned).toEqual([{ label: 'Rata', amount: 199, date: '2026-11-10' }]);
  });

  it('solo conti risparmio: contano tutti, savings null', async () => {
    p.account.findMany.mockResolvedValue([{ id: 'S', name: 'Salvadanaio', color: null, role: 'SAVINGS' }]);
    plannedRows = [];
    setup([bank('S', 300)], { basis: 'none', dailyRate: 0, high: 0, shareByAccount: {} });
    const out = await forecast();
    expect(out).toMatchObject({ mode: 'single', currentBalance: 300, savings: null, margin: null, stages: [{ amount: 300 }] });
  });

  it('carta senza conto collegato: il suo addebito è un\'uscita senza conto nel margine', async () => {
    const z = { id: 'Z', type: 'CREDIT_CARD', openingBalance: 0, billingDay: 20, closingDay: 12, linkedAccountId: null, balance: -50, archived: false };
    plannedRows = [row('Z', 11, 40, 'Spesa carta')];
    setup(
      [bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 300), z],
      { basis: 'none', dailyRate: 0, high: 0, shareByAccount: {} },
    );
    const out = await forecast();
    expect(out.unassigned).toHaveLength(1);
    expect(out.unassigned[0]).toMatchObject({ label: 'Addebito Carta Z' });
    expect(out.margin.unassigned).toBe(out.unassigned[0].amount);
    expect(out.currentBalance).toBe(428.05); // lo spendibile non ne risente
  });

  const four = () => [bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 300)];

  // Carta attiva collegata a Intesa: la sua quota di ritmo resta sul margine (addebito il 29).
  const cardI = { id: 'CI', type: 'CREDIT_CARD', openingBalance: 0, billingDay: 29, closingDay: 28, linkedAccountId: 'I', balance: 0, archived: false };

  it('review 1: cover con ritmo stimabile usa il minimo CON ritmo di margine e risparmi', async () => {
    plannedRows = plannedRows.filter((r) => r.description !== 'Rata');
    setup([...four(), cardI], { basis: 'periods', dailyRate: 40, high: 50, shareByAccount: { P: 0.9, CI: 0.1 } });
    const out = await forecast();
    // PostePay 36/g × 19 = 684; carta 4/g × 18 (11→28/11) = 72 addebitati il 29 su Intesa
    expect(out.verdict).toMatchObject({ state: 'risk', shortfall: 175.95 });
    expect(out.margin.amount).toBe(112.29);
    expect(out.cover).toEqual([
      { source: 'margin', name: 'Intesa', amount: 40.29 },
      { source: 'savings', name: 'Salvadanaio', amount: 135.66 },
    ]);
  });

  it('review 1: il conto del margine resta negli alert per le spese abituali', async () => {
    plannedRows = plannedRows.filter((r) => r.description !== 'Rata');
    setup([...four(), cardI], { basis: 'periods', dailyRate: 10, high: 12, shareByAccount: { CI: 1 } });
    let out = await forecast();
    expect(out.verdict.state).toBe('ok');
    expect(out.margin.amount).toBe(112.29);
    expect(out.accountAlerts).toEqual([
      { id: 'I', name: 'Intesa', severity: 'usual', date: '2026-11-29', amount: 67.71, donor: { id: 'S', name: 'Salvadanaio' } },
    ]);
    // Con la rata su Intesa il margine è negativo: lo mostra margin, nessun alert.
    plannedRows.push(row('I', 10, 199, 'Rata'));
    vi.clearAllMocks();
    setup([...four(), cardI], { basis: 'periods', dailyRate: 10, high: 12, shareByAccount: { CI: 1 } });
    out = await forecast();
    expect(out.margin.amount).toBeLessThan(0);
    expect(out.accountAlerts).toEqual([]);
  });

  it('review 2: gli stessi soldi non si offrono due volte (margine → alert → cover)', async () => {
    plannedRows.push(row('P', 12, 674.25, 'Caparra')); // PostePay va a −250
    const out = await forecast();
    expect(out.margin.donor).toEqual({ id: 'S', name: 'Salvadanaio' }); // promessi 86,71 su 300
    // 250 > 213,29 residui sul Salvadanaio; Intesa non può (margine negativo)
    expect(out.accountAlerts).toEqual([
      { id: 'P', name: 'PostePay', severity: 'commitments', date: '2026-11-12', amount: 250, donor: null },
    ]);
    expect(out.verdict).toMatchObject({ state: 'uncovered', shortfall: 166.2 });
    expect(out.cover).toEqual([{ source: 'savings', name: 'Salvadanaio', amount: 166.2 }]);
  });

  it('review 2: con il residuo esaurito il cover non offre nulla', async () => {
    p.account.findMany.mockResolvedValue([
      { id: 'I', name: 'Intesa', color: null, role: 'INCOME_BILLS' },
      { id: 'P', name: 'PostePay', color: null, role: 'SPENDING' },
      { id: 'K', name: 'Contanti', color: null, role: 'SPENDING' },
      { id: 'S', name: 'Salvadanaio', color: null, role: 'SAVINGS' },
    ]);
    setup([bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 86.71)], { basis: 'none', dailyRate: 0, high: 0, shareByAccount: {} });
    plannedRows.push(row('P', 12, 674.25, 'Caparra'));
    const out = await forecast();
    expect(out.margin.donor).toEqual({ id: 'S', name: 'Salvadanaio' });
    expect(out.cover).toEqual([]);
  });

  describe('simulate: gruppo del conto pagante', () => {
    it('PostePay → spendibile, limitato dal conto', async () => {
      const out = (await simulate({ ...base, amount: 50, accountId: 'P' })).json.mock.calls[0][0];
      expect(out).toMatchObject({
        scope: 'spendable', scopeNames: ['PostePay', 'Contanti'], outcome: 'yes',
        maxSpend: 424.25, limit: { before: 424.25, after: 374.25 },
      });
    });

    it('Intesa → margine, già scoperto per la rata', async () => {
      const out = (await simulate({ ...base, amount: 50, accountId: 'I' })).json.mock.calls[0][0];
      expect(out).toMatchObject({
        scope: 'margin', scopeNames: ['Intesa'], outcome: 'no', reason: 'commitments',
        blocking: { date: '2026-11-20', label: 'Addebito carta', missing: 136.71 },
        maxSpend: 0,
        accountIssue: { accountId: 'I', name: 'Intesa', amount: 136.71, date: '2026-11-20', donor: { id: 'S', name: 'Salvadanaio' } },
      });
    });

    it('review 3: otherShortfall segnala il margine scoperto (ritmo stimabile), outcome invariato', async () => {
      setup(four(), { basis: 'periods', dailyRate: 5, high: 7, shareByAccount: { P: 1 } });
      const out = (await simulate({ ...base, amount: 50, accountId: 'P' })).json.mock.calls[0][0];
      expect(out).toMatchObject({
        scope: 'spendable', outcome: 'yes',
        otherShortfall: { kind: 'commitments', name: 'Intesa', amount: 86.71, date: '2026-11-20' },
      });
      const fromMargin = (await simulate({ ...base, amount: 50, accountId: 'I' })).json.mock.calls[0][0];
      expect(fromMargin).toMatchObject({ scope: 'margin', otherShortfall: null });
    });

    it('Salvadanaio → risparmi', async () => {
      const out = (await simulate({ ...base, amount: 50, accountId: 'S' })).json.mock.calls[0][0];
      expect(out).toMatchObject({ scope: 'savings', scopeNames: ['Salvadanaio'], outcome: 'yes', maxSpend: 300 });
    });

    it('carta senza conto collegato → margine', async () => {
      const z = { id: 'Z', type: 'CREDIT_CARD', openingBalance: 0, billingDay: 5, closingDay: 25, linkedAccountId: null, balance: 0, archived: false };
      setup(
        [bank('I', 597.3), bank('P', 424.25), bank('K', 3.8), bank('S', 300), z],
        { basis: 'none', dailyRate: 0, high: 0, shareByAccount: {} },
      );
      const out = (await simulate({ ...base, amount: 50, accountId: 'Z' })).json.mock.calls[0][0];
      expect(out).toMatchObject({ scope: 'margin', scopeNames: ['Intesa'], chargeAfterPayday: '2026-12-05', accountIssue: null });
    });
  });
});

// In split le spese abituali pagate direttamente dal conto bills si confrontano con
// lo spendibile (PostePay senza storico, di solito si spende da Principale).
describe('Uso del conto — ritmo pagato dal conto bills', () => {
  beforeEach(() => {
    plannedRows = [];
    p.account.findMany.mockResolvedValue([
      { id: 'M', name: 'Principale', color: null, role: 'INCOME_BILLS' },
      { id: 'P', name: 'PostePay', color: null, role: 'SPENDING' },
    ]);
    // 25/g × 19 giorni = 475 di spese abituali, tutte storicamente da Principale
    setup([bank('M', 1000), bank('P', 424.25)], { basis: 'periods', dailyRate: 25, high: 30, shareByAccount: { M: 1 } });
  });

  it('il verdetto sullo spendibile le conta, il margine no', async () => {
    const res = mockRes();
    await getForecast({ userId: 'u1' } as any, res);
    const out = res.json.mock.calls[0][0];
    expect(out).toMatchObject({
      mode: 'split', currentBalance: 424.25,
      rhythm: { remaining: 475 },
      atEve: { standard: 424.25, withRhythm: -50.75 },
      verdict: { state: 'risk', shortfall: 50.75 },
      margin: { amount: 1000, date: null, donor: null },
      cover: [{ source: 'margin', name: 'Principale', amount: 50.75 }],
      accountAlerts: [], // non attribuite a PostePay
    });
  });

  it('simulate: lo spendibile le include, il margine no', async () => {
    const fromP = (await simulate({ ...base, amount: 10, accountId: 'P' })).json.mock.calls[0][0];
    expect(fromP).toMatchObject({ scope: 'spendable', outcome: 'yes_but', accountIssue: null });
    const fromM = (await simulate({ ...base, amount: 980, accountId: 'M' })).json.mock.calls[0][0];
    // Il margine regge, ma lo spendibile con le spese abituali no: segnalato, outcome invariato.
    expect(fromM).toMatchObject({
      scope: 'margin', outcome: 'yes', surplus: 20,
      otherShortfall: { kind: 'usual', name: 'PostePay', amount: 50.75, date: '2026-11-27' },
    });
  });

  it('simulate dai risparmi: usual dallo spendibile, ma gli impegni hanno priorità', async () => {
    p.account.findMany.mockResolvedValue([
      { id: 'M', name: 'Principale', color: null, role: 'INCOME_BILLS' },
      { id: 'P', name: 'PostePay', color: null, role: 'SPENDING' },
      { id: 'S', name: 'Salvadanaio', color: null, role: 'SAVINGS' },
    ]);
    setup([bank('M', 1000), bank('P', 424.25), bank('S', 300)], { basis: 'periods', dailyRate: 25, high: 30, shareByAccount: { M: 1 } });
    let out = (await simulate({ ...base, amount: 50, accountId: 'S' })).json.mock.calls[0][0];
    expect(out).toMatchObject({ scope: 'savings', otherShortfall: { kind: 'usual', name: 'PostePay', amount: 50.75 } });

    plannedRows = [planned('M', 20, 1010, 'Affitto')]; // margine a −10: impegni prima delle abituali
    out = (await simulate({ ...base, amount: 50, accountId: 'S' })).json.mock.calls[0][0];
    expect(out.otherShortfall).toEqual({ kind: 'commitments', name: 'Principale', amount: 10, date: '2026-11-20' });
  });

  it('single invariato: la quota resta sul conto', async () => {
    p.account.findMany.mockResolvedValue([
      { id: 'M', name: 'Principale', color: null, role: 'INCOME_BILLS' },
      { id: 'P', name: 'PostePay', color: null, role: 'INCOME_BILLS' },
    ]);
    const res = mockRes();
    await getForecast({ userId: 'u1' } as any, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({
      mode: 'single', currentBalance: 1424.25, rhythm: { remaining: 475 }, verdict: { state: 'ok', surplus: 949.25 },
    });
  });
});
