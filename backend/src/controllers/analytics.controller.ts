import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../types';
import { analyticsCache } from '../utils/analyticsCache';
import { getAccountsWithBalances, getLiquidBalance, sharedTransferLegs, type AccountBalance } from '../utils/balance';
import { loadPayPeriod, serializePayPeriod, addDays, startOfDay, daysBetween, calendarPeriods, payPeriodsForAnalysis } from '../utils/payPeriod';
import { loadSpendingRhythm, loadClassifiedExpenses, isoDay, RHYTHM_PERIODS, type SpendingRhythm } from '../utils/spendingRhythm';
import { buildProjectedPoints, buildRhythmEvents, collectProjectionEvents, dayKey, type FutureEvent } from '../utils/projection';
import { cycleWindowFor, effectiveClosingDay, nextBillingDate } from '../utils/billingCycle';
import { ACCOUNT_REQUIRED_ERROR } from '../utils/ownership';
import { isPositiveAmount } from '../utils/queryParams';
import {
  round2, endOfDaySeries, minOf, isNegative, firstNegative, lastOf, buildStages, spendableAt,
  biggestExpenseLabel, buildVerdict, pickDonorByRole, usualInCategory, sumParts,
  type Cap, type Part, type Role,
} from '../utils/forecast';

// ── Stima fino al prossimo stipendio ─────────────────────────────────────────
//
//   Risponde a "quanto posso spendere IN TUTTO fino al prossimo accredito, e ci
//   arrivo?". Orizzonte: da oggi al giorno PRIMA dello stipendio (periodo di paga,
//   non mese solare). Stessi eventi della proiezione (collectProjectionEvents:
//   ricorrenti, pianificate, rate, addebiti carta) + il ritmo quotidiano stimato
//   dagli ultimi periodi di paga (spesa variabile, vedi spendingRhythm).
//   Serie "fine giornata", tappe e verdetto: utils/forecast.ts (puro).
//
//   «Uso del conto» (Account.role): ogni conto BANK attivo si proietta da solo
//   (con le sue carte collegate) e le serie si sommano per gruppo:
//     spending = SPENDING, bills = INCOME_BILLS, savings = SAVINGS.
//   Lo spendibile è spending se esiste (mode 'split'), altrimenti bills ('single');
//   solo conti risparmio → tutti. Le uscite senza un conto BANK attivo (accountId
//   null, carte non collegate, conti archiviati) vanno nel gruppo bills, o nello
//   spendibile se bills è vuoto; le entrate senza conto si ignorano (prudenza).
//   Senza conti BANK: tutta la liquidità, come prima.
//   getForecast e simulateForecast passano dalla stessa computeScenario.

type ForecastContext = Awaited<ReturnType<typeof loadForecastContext>>;
type Rates = Pick<SpendingRhythm, 'dailyRate' | 'high' | 'shareByAccount'>;
type Simulated = { date: Date; amount: number; accountId: string | null; label: string };
type ScopeKind = 'spendable' | 'margin' | 'savings';

async function loadForecastContext(userId: string, now: Date) {
  const today = startOfDay(now);
  const payPeriod = await loadPayPeriod(userId, now, RHYTHM_PERIODS);
  const accounts = await getAccountsWithBalances(userId);
  const currentBalance = await getLiquidBalance(userId, accounts);
  // Solo denaro personale: i cointestati (e le loro carte) non entrano nella stima.
  const typical = await loadSpendingRhythm(userId, payPeriod, accounts.length > 0 ? accounts.filter((a) => !a.shared).map((a) => a.id) : null, now);

  // Orizzonte: oggi → vigilia dell'accredito (fine giornata); se è già passata, solo oggi.
  const eve = addDays(payPeriod.nextPayday, -1);
  const daysRemaining = Math.max(0, daysBetween(today, eve));
  // Fino allo stipendio si spende quanto RESTA delle spese di sempre (solito − già
  // speso), spalmato sui giorni rimasti; la fascia alta in proporzione.
  const rhythm: SpendingRhythm = typical.usual && daysRemaining > 0
    ? {
        ...typical,
        dailyRate: typical.usual.remaining / daysRemaining,
        high: typical.dailyRate > 0 ? (typical.usual.remaining / daysRemaining) * (typical.high / typical.dailyRate) : 0,
      }
    : typical;
  const rangeStart = today;
  const rangeEnd = new Date(Math.max(eve.getTime(), today.getTime()));
  rangeEnd.setHours(23, 59, 59, 999);

  const meta = new Map(
    (await prisma.account.findMany({ where: { userId }, select: { id: true, name: true, color: true, role: true } }))
      .map((m) => [m.id, m]),
  );
  const nameOf = (id: string) => meta.get(id)?.name ?? 'Conto';
  const roleOf = (id: string): Role => (meta.get(id)?.role as Role | undefined) ?? 'INCOME_BILLS';

  const bankAccounts = accounts.filter((a) => a.type === 'BANK' && !a.archived && !a.shared);
  const bankIds = new Set(bankAccounts.map((a) => a.id));
  // Conti "assegnati": BANK attivi + carte collegate a uno di essi. Tutto il resto è "senza conto".
  const assignedIds = new Set([
    ...bankIds,
    ...accounts.filter((a) => a.type === 'CREDIT_CARD' && a.linkedAccountId && bankIds.has(a.linkedAccountId)).map((a) => a.id),
  ]);

  const idsOf = (role: Role) => bankAccounts.filter((a) => roleOf(a.id) === role).map((a) => a.id);
  const spending = idsOf('SPENDING');
  const bills = idsOf('INCOME_BILLS');
  const mode: 'split' | 'single' = spending.length > 0 ? 'split' : 'single';
  let spendable = mode === 'split' ? spending : bills;
  let savings = idsOf('SAVINGS');
  if (spendable.length === 0) {
    spendable = bankAccounts.map((a) => a.id); // solo conti risparmio: contano tutti
    savings = [];
  }
  // Margine = gruppo bills separato dallo spendibile (solo in split). Le uscite
  // senza conto vanno lì; altrimenti nello spendibile.
  const groups = { mode, spendable, bills: mode === 'split' ? bills : [], savings };
  const balanceOf = (ids: string[]) => ids.reduce((s, id) => s + bankAccounts.find((a) => a.id === id)!.balance, 0);

  return {
    userId, now, today, payPeriod, accounts, currentBalance, rhythm,
    daysRemaining, rangeStart, rangeEnd, eveDate: isoDay(rangeEnd), bankAccounts,
    nameOf, roleOf, colorOf: (id: string) => meta.get(id)?.color ?? null,
    assignedIds, groups, balanceOf,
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
  const central = rhythmEvents(rates.dailyRate);
  return {
    ccEvents: c.ccEvents,
    ...series(ctx, startBalance, c.events, central, rhythmEvents(rates.high)),
    income: c.projectedIncome,
    expense: c.projectedExpense,
    events: c.events,
  };
}
type Scope = Awaited<ReturnType<typeof projectScope>>;

function series(ctx: ForecastContext, start: number, events: FutureEvent[], central: { date: Date; amount: number; type: 'INCOME' | 'EXPENSE' }[], high: typeof central) {
  const cap = (extra: typeof central): Cap => {
    const all = [...events, ...extra];
    return endOfDaySeries(buildProjectedPoints(start, all, ctx.rangeStart, ctx.rangeEnd), all);
  };
  return { standard: cap([]), withRhythm: cap(central), high: cap(high), rhythmTotal: central.reduce((s, e) => s + e.amount, 0) };
}

// Uscite senza un conto BANK attivo (dalla proiezione globale) + la quota di ritmo
// di quei conti ('none', archiviati, carte non collegate). Saldo di partenza 0,
// entrate ignorate.
function orphanPart(ctx: ForecastContext, global: Scope, rates: Rates): Part<FutureEvent> {
  const { accounts, assignedIds, rangeStart, rangeEnd, now } = ctx;
  const events = global.events.filter((e) => e.type === 'EXPENSE' && !(e.accountId && assignedIds.has(e.accountId)));
  const shareByAccount = Object.fromEntries(Object.entries(rates.shareByAccount).filter(([id]) => !assignedIds.has(id)));
  const orphanCards = accounts.filter((a) => a.type === 'CREDIT_CARD' && !assignedIds.has(a.id));
  const rhythmEvents = (rate: number) => buildRhythmEvents({
    rate, shareByAccount, accounts, scopeId: null, rangeStart, rangeEnd,
    ccEvents: global.ccEvents, ccAccountsForCharge: orphanCards, now,
  });
  return {
    ...series(ctx, 0, events, rhythmEvents(rates.dailyRate), rhythmEvents(rates.high)),
    income: 0,
    expense: events.reduce((s, e) => s + e.amount, 0),
    events,
  };
}

// In split le spese abituali pagate DIRETTAMENTE da conti non-spending (bills,
// risparmi, archiviati, 'none') si confrontano con lo spendibile: escono dalle
// quote dei singoli conti e diventano una parte del solo gruppo spendibile (non di
// un conto spending, così gli alert per conto non cambiano). Le quote delle carte
// attive restano dove sono (addebito sul conto collegato). In single: invariato.
function splitShares(ctx: ForecastContext, shareByAccount: Record<string, number>) {
  if (ctx.groups.mode !== 'split') return { kept: shareByAccount, moved: 0 };
  const byId = new Map(ctx.accounts.map((a) => [a.id, a]));
  const spending = new Set(ctx.groups.spendable);
  const kept: Record<string, number> = {};
  let moved = 0;
  for (const [id, share] of Object.entries(shareByAccount)) {
    const a = byId.get(id);
    const activeCard = a?.type === 'CREDIT_CARD' && !a.archived;
    const owner = a?.type === 'CREDIT_CARD' ? a.linkedAccountId : id; // carta archiviata: paga il conto collegato
    if (activeCard || (owner && spending.has(owner))) kept[id] = share;
    else moved += share;
  }
  return { kept, moved };
}

// Uscita quotidiana (da domani) della quota spostata sullo spendibile.
function relocatedPart(ctx: ForecastContext, rates: Rates, share: number): Part<FutureEvent> {
  const { rangeStart, rangeEnd, now } = ctx;
  const daily = (rate: number) => buildRhythmEvents({
    rate, shareByAccount: { moved: share }, accounts: [], scopeId: null,
    rangeStart, rangeEnd, ccEvents: [], ccAccountsForCharge: [], now,
  });
  return { ...series(ctx, 0, [], daily(rates.dailyRate), daily(rates.high)), income: 0, expense: 0, events: [] };
}

// Liquidità globale + ogni conto BANK attivo, sommati per gruppo.
async function computeScenario(ctx: ForecastContext, rates: Rates, simulated?: Simulated) {
  const { kept, moved } = splitShares(ctx, rates.shareByAccount);
  const scopedRates: Rates = { ...rates, shareByAccount: kept };
  const [global, ...scoped] = await Promise.all([
    projectScope(ctx, null, ctx.currentBalance, rates, simulated),
    ...ctx.bankAccounts.map((a) => projectScope(ctx, a.id, a.balance, scopedRates, simulated)),
  ]);
  const byAccount = new Map<string, Scope>(ctx.bankAccounts.map((a, i) => [a.id, scoped[i]]));
  if (ctx.bankAccounts.length === 0) {
    return { byAccount, orphan: null, spendable: global as Part<FutureEvent>, margin: null, savings: null };
  }
  const { groups } = ctx;
  const orphan = orphanPart(ctx, global, scopedRates);
  const orphanToMargin = groups.bills.length > 0;
  const part = (ids: string[], extra: Part<FutureEvent>[]) =>
    sumParts<FutureEvent>(global.standard, [...ids.map((id) => byAccount.get(id)!), ...extra]);
  return {
    byAccount,
    orphan,
    spendable: part(groups.spendable, [
      ...(orphanToMargin ? [] : [orphan]),
      ...(moved > 0 ? [relocatedPart(ctx, rates, moved)] : []),
    ]),
    margin: orphanToMargin ? part(groups.bills, [orphan]) : null,
    savings: groups.savings.length > 0 ? part(groups.savings, []) : null,
  };
}
type Scenario = Awaited<ReturnType<typeof computeScenario>>;

// Minimo su cui un conto può contare come donatore. Un conto del margine non può
// dare più del margine stesso (che sconta anche le uscite senza conto).
function donorMin(ctx: ForecastContext, sc: Scenario, id: string, kind: 'standard' | 'withRhythm') {
  const own = minOf(sc.byAccount.get(id)![kind]);
  return sc.margin && ctx.groups.bills.includes(id) ? Math.min(own, minOf(sc.margin[kind])) : own;
}

// promised: quanto è già stato offerto da ogni conto donatore (mai offrire due
// volte gli stessi soldi); il donatore scelto vi aggiunge `amount`.
function donorFor(
  ctx: ForecastContext, sc: Scenario, forRole: Role, exclude: string[], kind: 'standard' | 'withRhythm', amount: number,
  promised: Map<string, number> = new Map(),
) {
  const donor = pickDonorByRole(
    ctx.bankAccounts.map((a) => ({
      id: a.id, name: ctx.nameOf(a.id), role: ctx.roleOf(a.id),
      min: donorMin(ctx, sc, a.id, kind) - (promised.get(a.id) ?? 0),
    })),
    forRole, amount, new Set(exclude),
  );
  if (donor) promised.set(donor.id, (promised.get(donor.id) ?? 0) + amount);
  return donor;
}

export const getForecast = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;

    const cacheKey = analyticsCache.keys.forecast(userId);
    const cached = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    const now = new Date();
    const ctx = await loadForecastContext(userId, now);
    const { rhythm, daysRemaining, groups, nameOf } = ctx;
    const sc = await computeScenario(ctx, rhythm);
    const sp = sc.spendable;
    const hasBanks = ctx.bankAccounts.length > 0;

    const currentBalance = hasBanks ? ctx.balanceOf(groups.spendable) : ctx.currentBalance;
    const standardAtEve = currentBalance + sp.income - sp.expense;

    const verdict = buildVerdict({
      standard: sp.standard, withRhythm: sp.withRhythm, high: sp.high, basis: rhythm.basis,
      labelFor: (d) => biggestExpenseLabel(sp.events, d),
    });

    // Registro dei soldi già promessi, nell'ordine: donor del margine, alert per conto, cover.
    const promised = new Map<string, number>();
    const promisedBy = (ids: string[]) => ids.reduce((s, id) => s + (promised.get(id) ?? 0), 0);

    let margin: object | null = null;
    let marginAmount = 0;
    if (sc.margin) {
      marginAmount = round2(minOf(sc.margin.standard));
      margin = {
        amount: marginAmount,
        accountNames: groups.bills.map(nameOf),
        unassigned: round2(sc.orphan!.expense),
        date: firstNegative(sc.margin.standard),
        donor: marginAmount < 0 ? donorFor(ctx, sc, 'INCOME_BILLS', groups.bills, 'standard', -marginAmount, promised) : null,
      };
    }

    const savings = sc.savings
      ? { amount: round2(ctx.balanceOf(groups.savings)), accountNames: groups.savings.map(nameOf) }
      : null;

    const unassigned = (sc.orphan?.events ?? [])
      .filter((e) => e.source !== 'simulated')
      .map((e) => ({
        label: e.source === 'cc' && e.accountId ? `Addebito ${nameOf(e.accountId)}` : e.label,
        amount: round2(e.amount),
        date: dayKey(e.date),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Pianificate e rate senza conto (pagamento manuale): come i sospesi non pesano
    // sulle stime; si elencano soltanto.
    const manual = ctx.accounts.length === 0 ? [] : (await prisma.plannedTransaction.findMany({
      where: { userId, isPaid: false, type: 'EXPENSE', accountId: null, ccAccountId: null, plannedDate: { gte: ctx.rangeStart, lte: ctx.rangeEnd } },
      select: { description: true, amount: true, plannedDate: true },
      orderBy: { plannedDate: 'asc' },
    })).map((p) => ({ label: p.description, amount: round2(Number(p.amount)), date: dayKey(p.plannedDate!) }));

    const accountAlerts: object[] = [];
    if (ctx.bankAccounts.length > 1) {
      // In split con un solo conto bills, quel conto si guarda col margine (che
      // include le uscite senza conto): gli impegni scoperti li mostra già margin,
      // qui resta solo l'eventuale alert 'usual'.
      const marginAccount = sc.margin && groups.bills.length === 1 ? groups.bills[0] : null;
      for (const a of ctx.bankAccounts) {
        const isMarginAccount = a.id === marginAccount;
        const s = isMarginAccount ? sc.margin! : sc.byAccount.get(a.id)!;
        const role = ctx.roleOf(a.id);
        const kind = isNegative(s.standard) ? 'standard'
          : role !== 'SAVINGS' && (verdict.state === 'ok' || verdict.state === 'tight') && isNegative(s.withRhythm) ? 'withRhythm' : null;
        if (!kind || (isMarginAccount && kind === 'standard')) continue;
        const amount = round2(-minOf(s[kind]));
        accountAlerts.push({
          id: a.id, name: nameOf(a.id),
          severity: kind === 'standard' ? 'commitments' : 'usual',
          date: firstNegative(s[kind]), amount,
          donor: donorFor(ctx, sc, role, [a.id], kind, amount, promised),
        });
      }
    }

    // Come coprire il buco dello spendibile: prima il margine, poi i risparmi.
    const cover: { source: 'margin' | 'savings'; name: string; amount: number }[] = [];
    if (verdict.state === 'risk' || verdict.state === 'uncovered') {
      let left = verdict.shortfall;
      const take = (source: 'margin' | 'savings', ids: string[], available: number) => {
        const amount = round2(Math.min(available, left));
        if (available <= 0 || amount <= 0) return;
        cover.push({ source, name: ids.map(nameOf).join(', '), amount });
        left = round2(left - amount);
      };
      // Con il ritmo stimabile margine e risparmi offrono il minimo CON ritmo; si
      // offre solo il residuo non già promesso.
      const kind = rhythm.basis === 'none' ? 'standard' : 'withRhythm';
      if (sc.margin) take('margin', groups.bills, round2(minOf(sc.margin[kind]) - promisedBy(groups.bills)));
      if (sc.savings) take('savings', groups.savings, round2(minOf(sc.savings[kind]) - promisedBy(groups.savings)));
    }


    const result = {
      payPeriod: serializePayPeriod(ctx.payPeriod, now),
      eveDate: ctx.eveDate,
      daysRemaining,
      mode: groups.mode,
      accounts: ctx.bankAccounts.map((a) => ({
        id: a.id, name: nameOf(a.id), color: ctx.colorOf(a.id), role: ctx.roleOf(a.id), balance: round2(a.balance),
      })),
      currentBalance: round2(currentBalance),
      known: { income: round2(sp.income), expenses: round2(sp.expense) },
      rhythm: {
        basis: rhythm.basis,
        dailyRate: rhythm.dailyRate,
        low: rhythm.low,
        high: rhythm.high,
        periods: rhythm.periods,
        current: rhythm.current,
        topCategories: rhythm.topCategories,
        usual: rhythm.usual,
        remaining: round2(sp.rhythmTotal),
      },
      atEve: {
        standard: round2(standardAtEve),
        withRhythm: round2(standardAtEve - sp.rhythmTotal),
      },
      stages: buildStages(sp.standard),
      verdict,
      margin,
      savings,
      cover,
      unassigned,
      manual,
      accountAlerts,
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
//   cacheata): confronta lo scenario "prima" con quello "dopo", sul gruppo del
//   conto pagante (spendibile, margine o risparmi).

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

    const { rhythm, daysRemaining, groups } = ctx;
    const usualEstimable = rhythm.basis !== 'none';
    const children = await prisma.category.findMany({ where: { userId, parentId: category.id }, select: { id: true } });
    // Con le spese di sempre: quanto resta del solito nella categoria e nelle sue figlie.
    const ids = new Set([category.id, ...children.map((c) => c.id)]);
    const usual = rhythm.usual
      ? round2(rhythm.usual.groups.filter((g) => ids.has(g.id)).reduce((s, g) => s + g.remaining, 0))
      : usualInCategory(rhythm.categoryDaily, [...ids], daysRemaining);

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

    // Conto che paga: il conto BANK scelto o, per una carta, il conto BANK attivo
    // collegato (carta senza: nessun controllo per conto, conta come uscita senza conto).
    const linked = account?.type === 'CREDIT_CARD' ? account.linkedAccountId : null;
    const payingId = !account ? null
      : account.type === 'BANK' ? account.id
      : linked && ctx.bankAccounts.some((a) => a.id === linked) ? linked : null;
    const payBefore = payingId ? before.byAccount.get(payingId) : undefined;
    const payAfter = payingId ? after.byAccount.get(payingId) : undefined;
    const payRole: Role = payingId ? ctx.roleOf(payingId) : 'INCOME_BILLS';

    // Gruppo di riferimento: quello del conto pagante (senza conto → come le uscite senza conto).
    const scope: ScopeKind = !payingId ? (before.margin ? 'margin' : 'spendable')
      : groups.bills.includes(payingId) ? 'margin'
      : groups.savings.includes(payingId) ? 'savings'
      : 'spendable';
    const pick = (sc: Scenario): Part<FutureEvent> => (scope === 'margin' ? sc.margin! : scope === 'savings' ? sc.savings! : sc.spendable);
    const refBefore = pick(before);
    const refAfter = pick(after);
    const scopeIds = scope === 'margin' ? groups.bills : scope === 'savings' ? groups.savings : groups.spendable;

    const hole = (cap: Cap) => ({ date: firstNegative(cap)!, missing: round2(-minOf(cap)) });
    const issue = (cap: Cap, kind: 'standard' | 'withRhythm') => {
      const h = hole(cap);
      return {
        accountId: payingId!, name: ctx.nameOf(payingId!), date: h.date, amount: h.missing,
        donor: donorFor(ctx, after, payRole, [payingId!], kind, h.missing),
      };
    };

    let outcome: 'yes' | 'yes_but' | 'no';
    let reason: 'commitments' | 'account' | null = null;
    let blocking: { date: string; label: string | null; missing: number } | null = null;
    let accountIssue: ReturnType<typeof issue> | null = null;
    if (isNegative(refAfter.standard)) {
      outcome = 'no';
      reason = 'commitments';
      const h = hole(refAfter.standard);
      blocking = { ...h, label: biggestExpenseLabel(refAfter.events, h.date) };
      if (payAfter && isNegative(payAfter.standard)) accountIssue = issue(payAfter.standard, 'standard');
    } else if (payAfter && isNegative(payAfter.standard)) {
      outcome = 'no';
      reason = 'account';
      const h = hole(payAfter.standard);
      blocking = { ...h, label: biggestExpenseLabel(payAfter.events, h.date) };
      accountIssue = issue(payAfter.standard, 'standard');
    } else if (usualEstimable && (isNegative(refAfter.withRhythm) || (payAfter && isNegative(payAfter.withRhythm)))) {
      outcome = 'yes_but';
      if (payAfter && isNegative(payAfter.withRhythm)) accountIssue = issue(payAfter.withRhythm, 'withRhythm');
    } else {
      outcome = 'yes';
    }

    // Scoperti altrove (dopo la spesa): margine fuori dal gruppo di riferimento o un
    // conto diverso da quello pagante (impegni); con scope margine/risparmi anche lo
    // spendibile che va sotto con le spese abituali (quei soldi ne sono la copertura).
    // Gli impegni hanno priorità, poi il peggiore. Non cambia l'outcome.
    type Other = { kind: 'commitments' | 'usual'; name: string; amount: number; date: string };
    let otherShortfall: Other | null = null;
    const consider = (kind: Other['kind'], name: string, cap: Cap) => {
      if (!isNegative(cap)) return;
      const h = hole(cap);
      const o: Other = { kind, name, amount: h.missing, date: h.date };
      const prev: Other | null = otherShortfall;
      if (!prev || (prev.kind === 'usual' && kind === 'commitments') || (prev.kind === kind && o.amount > prev.amount)) otherShortfall = o;
    };
    if (after.margin && scope !== 'margin') consider('commitments', groups.bills.map(ctx.nameOf).join(', '), after.margin.standard);
    for (const a of ctx.bankAccounts) {
      if (a.id !== payingId) consider('commitments', ctx.nameOf(a.id), after.byAccount.get(a.id)!.standard);
    }
    if (scope !== 'spendable' && usualEstimable) {
      consider('usual', groups.spendable.map(ctx.nameOf).join(', '), after.spendable.withRhythm);
    }

    let chargeAfterPayday: string | null = null;
    if (account?.type === 'CREDIT_CARD') {
      const due = nextBillingDate(account.billingDay ?? 15, cycleWindowFor(day, effectiveClosingDay(account)).periodEnd);
      if (due > ctx.rangeEnd) chargeAfterPayday = isoDay(due);
    }

    const shortfallOf = (cap: Cap) => (isNegative(cap) ? round2(-minOf(cap)) : 0);
    // Spendibile alla data: gruppo di riferimento, limitato dal conto pagante (senza fido).
    const spendable = (group: Cap, pay: Scope | undefined) =>
      pay ? Math.min(spendableAt(group, date), spendableAt(pay.standard, date)) : spendableAt(group, date);
    const maxSpend = spendable(refBefore.standard, payBefore);

    res.json({
      outcome,
      reason,
      usualEstimable,
      highRisk: outcome === 'yes' && usualEstimable && (isNegative(refAfter.high) || (!!payAfter && isNegative(payAfter.high))),
      chargeAfterPayday,
      eveDate: ctx.eveDate,
      scope,
      scopeNames: scopeIds.map(ctx.nameOf),
      limit: {
        until: buildStages(refBefore.standard).find((s) => s.until >= date)!.until,
        before: maxSpend,
        after: spendable(refAfter.standard, payAfter),
      },
      shortfall: { before: shortfallOf(refBefore.withRhythm), after: shortfallOf(refAfter.withRhythm) },
      redDate: { before: firstNegative(refBefore.withRhythm), after: firstNegative(refAfter.withRhythm) },
      surplus: outcome === 'yes' && usualEstimable ? round2(lastOf(refAfter.withRhythm)) : null,
      blocking,
      maxSpend,
      accountIssue,
      otherShortfall,
      usualInCategory: usual,
      usualGroupName: category.name,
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
    // Solo denaro personale: cointestati fuori, al loro posto la quota versata.
    const accountIds = accounts.length > 0 ? accounts.filter((a) => !a.shared).map((a) => a.id) : null;
    const from = periods[0].start;

    const [lines, incomeTx, categories, accountMeta, sharedLegs] = await Promise.all([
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
      sharedTransferLegs(userId, { gte: from, lte: now }),
    ]);

    const income = periods.map((p) => round2(
      incomeTx.filter((t) => t.date >= p.start && t.date < p.end).reduce((s, t) => s + Number(t.amount), 0)
      + sharedLegs.filter((t) => t.type === 'INCOME' && t.date >= p.start && t.date < p.end).reduce((s, t) => s + Number(t.amount), 0),
    ));
    // Quota versata sui cointestati: uscita personale, voce a sé (categoria sintetica).
    const SHARED_CAT = { id: 'shared-contribution', name: 'Conti cointestati', color: '#78716c', icon: null, parentId: null, nature: null, sortOrder: 9999 };
    const contribLines = sharedLegs.filter((t) => t.type === 'EXPENSE').map((t) => ({
      date: t.date, amount: Number(t.amount), categoryId: SHARED_CAT.id, kind: 'fixed' as const,
      accountId: t.accountId, description: t.description, txId: t.id,
    }));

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
      lines: [...lines, ...contribLines].map((l) => ({
        date: isoDay(l.date),
        amount: round2(l.amount),
        categoryId: l.categoryId,
        kind: l.kind,
        accountId: l.accountId,
        description: l.description,
        txId: l.txId,
      })),
      categories: [
        ...categories.filter((c) => c.type === 'EXPENSE').map(({ type: _t, ...c }) => c),
        ...(contribLines.length > 0 ? [SHARED_CAT] : []),
      ],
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

    const sharedCards = accounts.filter((a) => a.shared && a.type === 'CREDIT_CARD').map((a) => a.id);
    // Rate e sospesi di un cointestato (o di una sua carta) non sono debiti/crediti personali.
    const sharedAll = accounts.filter((a) => a.shared).map((a) => a.id);
    const notOnShared = sharedAll.length === 0 ? {} : {
      AND: [
        { OR: [{ accountId: null }, { accountId: { notIn: sharedAll } }] },
        { OR: [{ ccAccountId: null }, { ccAccountId: { notIn: sharedAll } }] },
      ],
    };
    const [pendingCharges, planRates, suspended] = await Promise.all([
      prisma.plannedTransaction.findMany({
        // Addebiti di carte cointestate: li paga il conto cointestato, non l'utente.
        where: { userId, isPaid: false, ccAccountId: sharedCards.length > 0 ? { not: null, notIn: sharedCards } : { not: null } },
        select: { amount: true },
      }),
      prisma.plannedTransaction.findMany({
        where: { userId, isPaid: false, plan: { status: 'ACTIVE' }, ...notOnShared },
        select: { amount: true, plannedDate: true, plan: { select: { id: true, title: true, direction: true, status: true } } },
      }),
      prisma.plannedTransaction.findMany({
        where: { userId, isPaid: false, plannedDate: null, planId: null, ...notOnShared },
        select: { amount: true, type: true },
      }),
    ]);

    const ccOpen = accounts
      .filter((a) => a.type === 'CREDIT_CARD' && !a.archived && !a.shared && a.balance < 0)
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
