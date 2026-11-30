import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../types';
import { analyticsCache } from '../utils/analyticsCache';
import { getAccountsWithBalances, getLiquidBalance, type AccountBalance } from '../utils/balance';
import { loadPayPeriod, serializePayPeriod, addDays, startOfDay, daysBetween, calendarPeriods, payPeriodsForAnalysis } from '../utils/payPeriod';
import { loadSpendingRhythm, loadClassifiedExpenses, isoDay, type SpendingRhythm } from '../utils/spendingRhythm';
import { buildProjectedPoints, buildRhythmEvents, collectProjectionEvents } from '../utils/projection';
import { cycleWindowFor, effectiveClosingDay, nextBillingDate } from '../utils/billingCycle';
import { ACCOUNT_REQUIRED_ERROR } from '../utils/ownership';
import { isPositiveAmount } from '../utils/queryParams';
import {
  round2, endOfDaySeries, minOf, isNegative, firstNegative, lastOf, buildStages, spendableAt,
  biggestExpenseLabel, buildVerdict, pickDonor, buildRecoverable, usualInCategory, type Cap,
} from '../utils/forecast';

// ── Stima fino al prossimo stipendio ─────────────────────────────────────────
//
//   Risponde a "quanto posso spendere IN TUTTO fino al prossimo accredito, e ci
//   arrivo?". Orizzonte: da oggi al giorno PRIMA dello stipendio (periodo di paga,
//   non mese solare). Stessi eventi della proiezione (collectProjectionEvents:
//   ricorrenti, pianificate, rate, addebiti carta) + il ritmo quotidiano stimato
//   dagli ultimi periodi di paga (spesa variabile, vedi spendingRhythm).
//   Serie "fine giornata", tappe e verdetto: utils/forecast.ts (puro).
//   Con più conti BANK si guarda anche il singolo conto: senza fido conta il suo
//   timing, non solo la liquidità aggregata.
//   getForecast e simulateForecast passano dalla stessa computeScenario.

type ForecastContext = Awaited<ReturnType<typeof loadForecastContext>>;
type Rates = Pick<SpendingRhythm, 'dailyRate' | 'high' | 'shareByAccount'>;
type Simulated = { date: Date; amount: number; accountId: string | null; label: string };

async function loadForecastContext(userId: string, now: Date) {
  const today = startOfDay(now);
  const payPeriod = await loadPayPeriod(userId, now);
  const accounts = await getAccountsWithBalances(userId);
  const currentBalance = await getLiquidBalance(userId, accounts);
  const rhythm = await loadSpendingRhythm(userId, payPeriod, accounts.length > 0 ? accounts.map((a) => a.id) : null, now);

  // Orizzonte: oggi → vigilia dell'accredito (fine giornata); se è già passata, solo oggi.
  const eve = addDays(payPeriod.nextPayday, -1);
  const daysRemaining = Math.max(0, daysBetween(today, eve));
  const rangeStart = today;
  const rangeEnd = new Date(Math.max(eve.getTime(), today.getTime()));
  rangeEnd.setHours(23, 59, 59, 999);

  const bankAccounts = accounts.filter((a) => a.type === 'BANK' && !a.archived);
  const names = new Map<string, string>();
  if (bankAccounts.length > 1) {
    const meta = await prisma.account.findMany({ where: { userId }, select: { id: true, name: true } });
    for (const m of meta) names.set(m.id, m.name);
  }

  return {
    userId, now, today, payPeriod, accounts, currentBalance, rhythm,
    daysRemaining, rangeStart, rangeEnd, eveDate: isoDay(rangeEnd), bankAccounts,
    nameOf: (id: string) => names.get(id) ?? 'Conto',
  };
}

// Proietta uno scope (null = tutta la liquidità, altrimenti un conto BANK + le sue
// carte collegate): serie fine giornata solo impegni, con ritmo centrale e alto.
async function projectScope(ctx: ForecastContext, scopeId: string | null, startBalance: number, rates: Rates, simulated?: Simulated) {
  const { userId, accounts, rangeStart, rangeEnd, now } = ctx;
  const c = await collectProjectionEvents({ userId, accounts, scopeId, rangeStart, rangeEnd, withSuspended: false, now, simulated });
  const rhythmEvents = (rate: number) => buildRhythmEvents({
    rate, shareByAccount: rates.shareByAccount, accounts, scopeId,
    rangeStart, rangeEnd, ccEvents: c.ccEvents, ccAccountsForCharge: c.ccAccountsForCharge, now,
  });
  const series = (extra: ReturnType<typeof rhythmEvents>): Cap => {
    const events = [...c.events, ...extra];
    return endOfDaySeries(buildProjectedPoints(startBalance, events, rangeStart, rangeEnd), events);
  };
  const central = rhythmEvents(rates.dailyRate);
  return {
    collected: c,
    standard: series([]),
    withRhythm: series(central),
    high: series(rhythmEvents(rates.high)),
    rhythmTotal: central.reduce((s, e) => s + e.amount, 0),
  };
}
type Scope = Awaited<ReturnType<typeof projectScope>>;

// Liquidità globale + (con più conti BANK) ogni conto BANK attivo.
async function computeScenario(ctx: ForecastContext, rates: Rates, simulated?: Simulated) {
  const multi = ctx.bankAccounts.length > 1;
  const [global, ...scoped] = await Promise.all([
    projectScope(ctx, null, ctx.currentBalance, rates, simulated),
    ...(multi ? ctx.bankAccounts.map((a) => projectScope(ctx, a.id, a.balance, rates, simulated)) : []),
  ]);
  const byAccount = new Map<string, Scope>(multi ? ctx.bankAccounts.map((a, i) => [a.id, scoped[i]]) : []);
  return { global, byAccount };
}

const donorFor = (ctx: ForecastContext, byAccount: Map<string, Scope>, excludeId: string, kind: 'standard' | 'withRhythm', amount: number) =>
  pickDonor(
    ctx.bankAccounts.filter((a) => a.id !== excludeId).map((a) => ({ id: a.id, name: ctx.nameOf(a.id), min: minOf(byAccount.get(a.id)![kind]) })),
    amount,
  );

export const getForecast = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;

    const cacheKey = analyticsCache.keys.forecast(userId);
    const cached = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    const now = new Date();
    const ctx = await loadForecastContext(userId, now);
    const { rhythm, daysRemaining, currentBalance } = ctx;
    const { global, byAccount } = await computeScenario(ctx, rhythm);

    const knownIncome = global.collected.projectedIncome;
    const knownExpenses = global.collected.projectedExpense;
    const standardAtEve = currentBalance + knownIncome - knownExpenses;

    const verdict = buildVerdict({
      standard: global.standard, withRhythm: global.withRhythm, high: global.high, basis: rhythm.basis,
      labelFor: (d) => biggestExpenseLabel(global.collected.events, d),
    });

    const accountAlerts: object[] = [];
    for (const a of ctx.bankAccounts) {
      const s = byAccount.get(a.id);
      if (!s) continue;
      const kind = isNegative(s.standard) ? 'standard'
        : (verdict.state === 'ok' || verdict.state === 'tight') && isNegative(s.withRhythm) ? 'withRhythm' : null;
      if (!kind) continue;
      const amount = round2(-minOf(s[kind]));
      accountAlerts.push({
        id: a.id, name: ctx.nameOf(a.id),
        severity: kind === 'standard' ? 'commitments' : 'usual',
        date: firstNegative(s[kind]), amount,
        donor: donorFor(ctx, byAccount, a.id, kind, amount),
      });
    }

    const categories = await prisma.category.findMany({
      where: { userId },
      select: { id: true, name: true, icon: true, color: true, parentId: true, nature: true },
    });

    const result = {
      payPeriod: serializePayPeriod(ctx.payPeriod, now),
      eveDate: ctx.eveDate,
      daysRemaining,
      currentBalance: round2(currentBalance),
      known: { income: round2(knownIncome), expenses: round2(knownExpenses) },
      rhythm: {
        basis: rhythm.basis,
        dailyRate: rhythm.dailyRate,
        low: rhythm.low,
        high: rhythm.high,
        periods: rhythm.periods,
        current: rhythm.current,
        topCategories: rhythm.topCategories,
        remaining: round2(global.rhythmTotal),
      },
      atEve: {
        standard: round2(standardAtEve),
        withRhythm: round2(standardAtEve - global.rhythmTotal),
      },
      stages: buildStages(global.standard),
      verdict,
      accountAlerts,
      recoverable: buildRecoverable(rhythm.categoryDaily, categories, daysRemaining),
    };

    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get forecast error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── «Posso permettermelo?» ───────────────────────────────────────────────────
//
//   Stesso calcolo di getForecast con in più una spesa ipotetica (mai salvata, mai
//   cacheata): confronta lo scenario "prima" con quello "dopo".

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export const simulateForecast = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { amount, categoryId, date, accountId, replacesUsual } = req.body || {};

    if (!isPositiveAmount(amount)) return res.status(400).json({ error: 'Importo non valido' });
    if (typeof categoryId !== 'string' || !categoryId) return res.status(400).json({ error: 'Seleziona una categoria' });
    if (typeof date !== 'string' || !ISO_DAY.test(date)) return res.status(400).json({ error: 'Data non valida' });
    const [y, m, d] = date.split('-').map(Number);
    const day = new Date(y, m - 1, d); // giorno locale
    if (isoDay(day) !== date) return res.status(400).json({ error: 'Data non valida' });
    if (accountId !== undefined && accountId !== null && typeof accountId !== 'string') {
      return res.status(400).json({ error: 'Conto non valido' });
    }
    if (replacesUsual !== undefined && typeof replacesUsual !== 'boolean') {
      return res.status(400).json({ error: 'Valore non valido' });
    }
    const now = new Date();
    if (date < isoDay(startOfDay(now))) return res.status(400).json({ error: 'La data non può essere nel passato' });

    const category = await prisma.category.findFirst({
      where: { id: categoryId, userId, type: 'EXPENSE' },
      select: { id: true, name: true },
    });
    if (!category) return res.status(400).json({ error: 'Categoria non valida' });

    const ctx = await loadForecastContext(userId, now);
    if (date > ctx.eveDate) return res.status(400).json({ error: 'Oltre lo stipendio non è ancora stimabile' });

    const active = ctx.accounts.filter((a) => !a.archived);
    let account: AccountBalance | null = null;
    if (accountId) {
      account = active.find((a) => a.id === accountId) ?? null;
      if (!account) return res.status(400).json({ error: 'Conto non valido' });
    } else if (active.length > 0) {
      return res.status(400).json({ error: ACCOUNT_REQUIRED_ERROR });
    }

    const { rhythm, daysRemaining } = ctx;
    const usualEstimable = rhythm.basis !== 'none';
    const children = await prisma.category.findMany({ where: { userId, parentId: category.id }, select: { id: true } });
    const usual = usualInCategory(rhythm.categoryDaily, [category.id, ...children.map((c) => c.id)], daysRemaining);

    let rates: Rates = rhythm;
    if (replacesUsual && daysRemaining > 0) {
      // ponytail: la spesa che sostituisce le solite uscite toglie dal ritmo una quota
      // spalmata su tutti i giorni rimasti (e su tutti i conti in proporzione), non
      // concentrata nella data scelta. Se serve precisione, togliere giorni dalla serie.
      const cut = Math.min(amount, usual) / daysRemaining;
      rates = { ...rhythm, dailyRate: Math.max(0, rhythm.dailyRate - cut), high: Math.max(0, rhythm.high - cut) };
    }

    const simulated: Simulated = { date: day, amount, accountId: account?.id ?? null, label: category.name };
    const [before, after] = await Promise.all([computeScenario(ctx, rhythm), computeScenario(ctx, rates, simulated)]);

    // Conto che paga: il conto BANK scelto o, per una carta, il conto collegato
    // (carta senza conto collegato: nessun controllo per conto).
    const payingId = !account ? null : account.type === 'BANK' ? account.id : account.linkedAccountId;
    const payBefore = payingId ? before.byAccount.get(payingId) : undefined;
    const payAfter = payingId ? after.byAccount.get(payingId) : undefined;

    const hole = (cap: Cap) => ({ date: firstNegative(cap)!, missing: round2(-minOf(cap)) });
    const issue = (cap: Cap, kind: 'standard' | 'withRhythm') => {
      const h = hole(cap);
      return {
        accountId: payingId!, name: ctx.nameOf(payingId!), date: h.date, amount: h.missing,
        donor: donorFor(ctx, after.byAccount, payingId!, kind, h.missing),
      };
    };

    let outcome: 'yes' | 'yes_but' | 'no';
    let reason: 'commitments' | 'account' | null = null;
    let blocking: { date: string; label: string | null; missing: number } | null = null;
    let accountIssue: ReturnType<typeof issue> | null = null;
    if (isNegative(after.global.standard)) {
      outcome = 'no';
      reason = 'commitments';
      const h = hole(after.global.standard);
      blocking = { ...h, label: biggestExpenseLabel(after.global.collected.events, h.date) };
      if (payAfter && isNegative(payAfter.standard)) accountIssue = issue(payAfter.standard, 'standard');
    } else if (payAfter && isNegative(payAfter.standard)) {
      outcome = 'no';
      reason = 'account';
      const h = hole(payAfter.standard);
      blocking = { ...h, label: biggestExpenseLabel(payAfter.collected.events, h.date) };
      accountIssue = issue(payAfter.standard, 'standard');
    } else if (usualEstimable && (isNegative(after.global.withRhythm) || (payAfter && isNegative(payAfter.withRhythm)))) {
      outcome = 'yes_but';
      if (payAfter && isNegative(payAfter.withRhythm)) accountIssue = issue(payAfter.withRhythm, 'withRhythm');
    } else {
      outcome = 'yes';
    }

    let chargeAfterPayday: string | null = null;
    if (account?.type === 'CREDIT_CARD') {
      const due = nextBillingDate(account.billingDay ?? 15, cycleWindowFor(day, effectiveClosingDay(account)).periodEnd);
      if (due > ctx.rangeEnd) chargeAfterPayday = isoDay(due);
    }

    const shortfallOf = (cap: Cap) => (isNegative(cap) ? round2(-minOf(cap)) : 0);
    // Spendibile alla data: globale, limitato dal conto pagante (senza fido).
    const spendable = (global: Cap, pay: Scope | undefined) =>
      pay ? Math.min(spendableAt(global, date), spendableAt(pay.standard, date)) : spendableAt(global, date);
    const maxSpend = spendable(before.global.standard, payBefore);

    res.json({
      outcome,
      reason,
      usualEstimable,
      highRisk: outcome === 'yes' && usualEstimable && (isNegative(after.global.high) || (!!payAfter && isNegative(payAfter.high))),
      chargeAfterPayday,
      eveDate: ctx.eveDate,
      limit: {
        until: buildStages(before.global.standard).find((s) => s.until >= date)!.until,
        before: maxSpend,
        after: spendable(after.global.standard, payAfter),
      },
      shortfall: { before: shortfallOf(before.global.withRhythm), after: shortfallOf(after.global.withRhythm) },
      redDate: { before: firstNegative(before.global.withRhythm), after: firstNegative(after.global.withRhythm) },
      surplus: outcome === 'yes' && usualEstimable ? round2(lastOf(after.global.withRhythm)) : null,
      blocking,
      maxSpend,
      accountIssue,
      usualInCategory: usual,
    });
  } catch (error) {
    console.error('Simulate forecast error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// Periodo di paga corrente (anteprima in Impostazioni e orizzonte "Stipendio").
export const getPayPeriod = async (req: AuthRequest, res: Response) => {
  try {
    const now = new Date();
    const payPeriod = await loadPayPeriod(req.userId!, now);
    res.json(serializePayPeriod(payPeriod, now));
  } catch (error) {
    console.error('Get pay period error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Analisi spese ────────────────────────────────────────────────────────────
//
//   Dati grezzi ma già normalizzati per la sezione Analisi: le righe di spesa
//   degli ultimi N periodi (di paga o mesi solari) alla data d'ACQUISTO, carte
//   incluse, classificate fisse/programmate/variabili; le entrate per periodo; e,
//   per il periodo in corso, gli impegni ancora attesi fino alla sua fine. Le
//   aggregazioni (categorie, abitudini, confronti) si fanno lato client: così il
//   drill-down non richiede altre chiamate.
//   Param: ?periods=3..12 (default 6), ?mode=pay|month (default pay).

export const getSpendingAnalysis = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const count = Math.min(Math.max(parseInt((req.query.periods as string) || '6', 10) || 6, 3), 12);
    const mode = req.query.mode === 'month' ? 'month' : 'pay';

    const cacheKey = analyticsCache.keys.spending(userId, `${mode}:${count}`);
    const cached = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    const now = new Date();
    const payPeriod = await loadPayPeriod(userId, now, count - 1);
    const periods = mode === 'pay' && payPeriod.configured
      ? payPeriodsForAnalysis(payPeriod)
      : calendarPeriods(now, count);
    const effectiveMode = mode === 'pay' && payPeriod.configured ? 'pay' : 'month';

    const accounts = await getAccountsWithBalances(userId);
    const accountIds = accounts.length > 0 ? accounts.map((a) => a.id) : null;
    const from = periods[0].start;

    const [lines, incomeTx, categories, accountMeta] = await Promise.all([
      loadClassifiedExpenses(userId, from, now, accountIds),
      prisma.transaction.findMany({
        where: {
          userId, type: 'INCOME', transferId: null, date: { gte: from, lte: now },
          ...(accountIds ? { accountId: { in: accountIds } } : {}),
          OR: [{ categoryId: null }, { category: { isSystem: false } }],
        },
        select: { date: true, amount: true },
      }),
      prisma.category.findMany({
        where: { userId },
        select: { id: true, name: true, color: true, icon: true, type: true, parentId: true, nature: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.account.findMany({
        where: { userId },
        select: { id: true, name: true, color: true, type: true, archivedAt: true },
      }),
    ]);

    const income = periods.map((p) => round2(
      incomeTx.filter((t) => t.date >= p.start && t.date < p.end).reduce((s, t) => s + Number(t.amount), 0),
    ));

    // Periodo in corso: impegni attesi da domani alla fine del periodo, alla data
    // d'acquisto (spese su carta incluse come acquisti, non come addebito).
    const current = periods[periods.length - 1];
    const today = startOfDay(now);
    const lastDay = addDays(current.end, -1);
    let knownRemaining = 0;
    if (lastDay > today) {
      const rangeEnd = new Date(lastDay);
      rangeEnd.setHours(23, 59, 59, 999);
      const c = await collectProjectionEvents({
        userId, accounts, scopeId: null, rangeStart: addDays(today, 1), rangeEnd, withSuspended: false, now,
      });
      knownRemaining = c.events
        .filter((e) => e.type === 'EXPENSE' && (e.source === 'recurring' || e.source === 'planned'))
        .reduce((s, e) => s + e.amount, 0)
        + c.ccEvents.filter((e) => e.signed > 0).reduce((s, e) => s + e.signed, 0);
    }

    const result = {
      mode: effectiveMode,
      payPeriodConfigured: payPeriod.configured,
      today: isoDay(today),
      periods: periods.map((p) => ({
        start: isoDay(p.start),
        end: isoDay(p.end),
        days: daysBetween(p.start, p.end),
        elapsedDays: p.isCurrent ? Math.min(daysBetween(p.start, today) + 1, daysBetween(p.start, p.end)) : daysBetween(p.start, p.end),
        isCurrent: p.isCurrent,
      })),
      income,
      knownRemaining: round2(knownRemaining),
      lines: lines.map((l) => ({
        date: isoDay(l.date),
        amount: round2(l.amount),
        categoryId: l.categoryId,
        kind: l.kind,
        accountId: l.accountId,
        description: l.description,
        txId: l.txId,
      })),
      categories: categories.filter((c) => c.type === 'EXPENSE').map(({ type: _t, ...c }) => c),
      accounts: accountMeta.map((a) => ({ id: a.id, name: a.name, color: a.color, type: a.type, archived: a.archivedAt !== null })),
    };

    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get spending analysis error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Patrimonio netto oggi ────────────────────────────────────────────────────
//
//   La liquidità (Σ conti BANK) non basta a dire quanto si possiede: qui si
//   aggiungono i crediti ancora da incassare e si tolgono i debiti ancora da
//   pagare. Non cacheato (poche query, dipende da molte mutation).
//     • Debito carte: ciclo aperto + addebiti di cicli chiusi non ancora pagati.
//     • Piani a rate: rate non pagate, per direzione (DEBT / CREDIT).
//     • Sospesi: importi noti senza data (uscite = debiti, entrate = crediti).

export const getNetWorthNow = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accounts = await getAccountsWithBalances(userId);
    const liquidity = await getLiquidBalance(userId, accounts);

    const [pendingCharges, planRates, suspended] = await Promise.all([
      prisma.plannedTransaction.findMany({
        where: { userId, isPaid: false, ccAccountId: { not: null } },
        select: { amount: true },
      }),
      prisma.plannedTransaction.findMany({
        where: { userId, isPaid: false, plan: { status: 'ACTIVE' } },
        select: { amount: true, plannedDate: true, plan: { select: { id: true, title: true, direction: true, status: true } } },
      }),
      prisma.plannedTransaction.findMany({
        where: { userId, isPaid: false, plannedDate: null, planId: null },
        select: { amount: true, type: true },
      }),
    ]);

    const ccOpen = accounts
      .filter((a) => a.type === 'CREDIT_CARD' && !a.archived && a.balance < 0)
      .reduce((s, a) => s - a.balance, 0);
    const ccDebt = ccOpen + pendingCharges.reduce((s, p) => s + Number(p.amount), 0);

    type PlanAgg = { id: string; title: string; remaining: number; count: number; nextDate: string | null };
    const byPlan = new Map<string, PlanAgg & { direction: string }>();
    for (const r of planRates) {
      if (!r.plan) continue;
      const e = byPlan.get(r.plan.id) ?? { id: r.plan.id, title: r.plan.title, direction: r.plan.direction, remaining: 0, count: 0, nextDate: null };
      e.remaining += Number(r.amount);
      e.count += 1;
      const d = r.plannedDate ? isoDay(r.plannedDate) : null;
      if (d && (!e.nextDate || d < e.nextDate)) e.nextDate = d;
      byPlan.set(r.plan.id, e);
    }
    const plans = Array.from(byPlan.values()).map((p) => ({ ...p, remaining: round2(p.remaining) }));
    const debtPlans = plans.filter((p) => p.direction === 'DEBT').sort((a, b) => b.remaining - a.remaining);
    const creditPlans = plans.filter((p) => p.direction === 'CREDIT').sort((a, b) => b.remaining - a.remaining);
    const debts = debtPlans.reduce((s, p) => s + p.remaining, 0);
    const credits = creditPlans.reduce((s, p) => s + p.remaining, 0);
    const suspendedOut = suspended.filter((s) => s.type === 'EXPENSE').reduce((s, p) => s + Number(p.amount), 0);
    const suspendedIn = suspended.filter((s) => s.type === 'INCOME').reduce((s, p) => s + Number(p.amount), 0);

    res.json({
      liquidity: round2(liquidity),
      credits: round2(credits),
      suspendedIn: round2(suspendedIn),
      ccDebt: round2(ccDebt),
      debts: round2(debts),
      suspendedOut: round2(suspendedOut),
      netWorth: round2(liquidity + credits + suspendedIn - ccDebt - debts - suspendedOut),
      debtPlans: debtPlans.map(({ direction: _d, ...p }) => p),
      creditPlans: creditPlans.map(({ direction: _d, ...p }) => p),
    });
  } catch (error) {
    console.error('Get net worth now error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};
