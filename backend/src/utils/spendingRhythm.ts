import prisma from './prisma';
import { loadSharedIds, notSharedWhere } from './balance';
import { expandToCategoryLines } from './categoryContributions';
import { addDays, daysBetween, startOfDay, type PayPeriodInfo, type PeriodRange } from './payPeriod';

// ── Ritmo quotidiano (spesa variabile) ───────────────────────────────────────
//
//   Stima quanto si spende al giorno OLTRE agli impegni già noti alla proiezione
//   (ricorrenti, pianificate, rate, addebiti carta). Base: gli ultimi periodi di
//   paga chiusi. Si contano gli ACQUISTI (anche su carta, alla data d'acquisto) ed
//   si escludono:
//     • trasferimenti tra conti;
//     • transazioni generate da ricorrenti (fromRecurringId) o da pianificate/rate
//       (fromPlannedId, più un ripiego euristico per lo storico senza collegamento);
//     • la categoria di sistema "Pagamento Carta" (addebito aggregato del ciclo:
//       le spese vere sono già contate come acquisti sulla carta).
//   Contano solo le «spese di sempre»: le categorie (sotto-categorie, non macro:
//   una macro mescola spese abituali e occasionali) presenti in tutti i periodi
//   tranne al massimo uno (con almeno 3 periodi). Regali e viaggi predefiniti non
//   lo sono mai. Il resto è una tantum (giroconti a persone, eventi): non si
//   stima, si mostra a parte.
//   Il tasso è la SOMMA delle mediane giornaliere dei gruppi (sui dati reali più
//   vicina al consuntivo della mediana del totale); la fascia è [min, max] dei
//   periodi. Nel periodo in corso, per gruppo: solito − già speso (mai sotto
//   zero) = quanto resta da spendere fino allo stipendio.

export interface RhythmLine {
  date: Date;
  amount: number;
  accountId: string | null;
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  icon: string | null;
  // Categoria occasionale per natura (regali, viaggi): mai tra le spese di sempre.
  occasional?: boolean;
  // Spesa di un conto cointestato: non è dell'utente. Serve solo a capire quanta
  // parte di un gruppo abituale è passata sul cointestato (vedi recentSplit).
  shared?: boolean;
}

export interface UsualGroup {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  usual: number;     // di solito in un periodo lungo come quello in corso
  spent: number;     // già speso nel periodo in corso
  remaining: number; // max(0, usual − spent)
}

export interface RhythmPeriodStat {
  start: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD (escluso)
  days: number;
  spent: number;
  rate: number;
}

export interface RhythmCategory {
  categoryId: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  daily: number;
  share: number; // 0–1
}

export interface SpendingRhythm {
  basis: 'periods' | 'current' | 'none';
  dailyRate: number;
  low: number;
  high: number;
  periods: RhythmPeriodStat[];
  current: { start: string; days: number; spent: number; rate: number };
  // Quota della spesa variabile per conto ('none' = transazioni senza conto).
  shareByAccount: Record<string, number>;
  topCategories: RhythmCategory[];
  // Spesa variabile al giorno per OGNI categoria (chiave categoryId, 'uncategorized'
  // per le righe senza categoria), non arrotondata.
  categoryDaily: Record<string, number>;
  // Spese di sempre del periodo in corso (solo con basis 'periods').
  usual: {
    groups: UsualGroup[];  // per residuo decrescente
    remaining: number;     // somma dei residui
    oneOffSpent: number;   // già speso nel periodo fuori dalle spese di sempre
  } | null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export const isoDay = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// Con meno giorni di così il ritmo del periodo corrente è troppo rumoroso per
// fare da base (usato solo se non esiste nessun periodo chiuso con dati).
const MIN_CURRENT_DAYS = 7;
const TOP_CATEGORIES = 5;
// Periodi di storico per le spese di sempre (da passare a loadPayPeriod).
export const RHYTHM_PERIODS = 6;
const MIN_USUAL_PERIODS = 3;

// Righe recenti per gruppo che decidono su quale conto pesa la sua spesa futura.
export const RECENT_LINES = 5;

// Ultime RECENT_LINES righe di un gruppo (PURA): quota personale (non cointestata)
// e come quella quota si divide tra i conti personali (somma 1).
export function recentSplit(lines: RhythmLine[], groupId: string): { personal: number; byAccount: Record<string, number> } {
  const recent = lines
    .filter((l) => groupOf(l).id === groupId)
    .sort((a, b) => b.date.getTime() - a.date.getTime())
    .slice(0, RECENT_LINES);
  const total = recent.reduce((s, l) => s + l.amount, 0);
  const mine = recent.filter((l) => !l.shared);
  const mineTotal = mine.reduce((s, l) => s + l.amount, 0);
  const byAccount: Record<string, number> = {};
  if (mineTotal > 0) {
    for (const l of mine) {
      const acc = l.accountId ?? 'none';
      byAccount[acc] = (byAccount[acc] ?? 0) + l.amount / mineTotal;
    }
  }
  return { personal: total > 0 ? mineTotal / total : 1, byAccount };
}

const groupOf = (l: RhythmLine) => ({ id: l.categoryId ?? 'uncategorized', name: l.categoryName, color: l.color, icon: l.icon });

// Categorie predefinite mai abituali (templateKey di utils/defaultCategories.ts).
export const OCCASIONAL_TEMPLATE_KEYS = new Set(['expense.family.gifts', 'expense.leisure.travel']);

// Funzione PURA (testabile).
//   lines         : righe di spesa variabile (già filtrate), anche fuori dai periodi.
//   periods       : periodi chiusi candidati (dal più vecchio).
//   activityDates : date di TUTTE le transazioni registrate (qualsiasi tipo). Un
//                   periodo è usabile solo se inizia dopo il primo movimento e ne
//                   contiene almeno uno: un periodo "vuoto" perché l'app non era
//                   usata abbasserebbe falsamente il ritmo.
export function estimateRhythm(
  allLines: RhythmLine[],
  periods: PeriodRange[],
  activityDates: Date[],
  currentStart: Date,
  now: Date,
  // Inizio del prossimo periodo (stipendio): dà la durata del periodo in corso.
  currentEnd?: Date,
): SpendingRhythm {
  const today = startOfDay(now);
  const inRange = (l: { date: Date }, start: Date, endExcl: Date) => l.date >= start && l.date < endExcl;

  const firstActivity = activityDates.reduce<Date | null>((m, d) => (!m || d < m ? d : m), null);
  const valid = firstActivity
    ? periods.filter((p) => p.start >= startOfDay(firstActivity) && activityDates.some((d) => inRange({ date: d }, p.start, p.end)))
    : [];
  const inPeriod = (p: PeriodRange) => allLines.filter((l) => inRange(l, p.start, p.end));

  // Gruppi «di sempre»: presenti in tutti i periodi validi tranne al massimo uno.
  // Con pochi periodi non si distingue: conta tutto.
  let usualIds: Set<string> | null = null;
  if (valid.length >= MIN_USUAL_PERIODS) {
    const seen = new Map<string, number>();
    for (const p of valid) {
      for (const id of new Set(inPeriod(p).filter((l) => !l.occasional).map((l) => groupOf(l).id))) seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    usualIds = new Set([...seen].filter(([, n]) => n >= valid.length - 1).map(([id]) => id));
  }
  // Righe dei gruppi abituali, cointestate comprese (servono solo a recentSplit e
  // alle mediane per gruppo, poi scalate); `mine` = solo le spese dell'utente.
  const groupLines = allLines.filter((l) => !l.occasional && (!usualIds || usualIds.has(groupOf(l).id)));
  const lines = groupLines.filter((l) => !l.shared);
  const myAll = allLines.filter((l) => !l.shared);

  const periodStats: RhythmPeriodStat[] = valid.map((p) => {
    const days = Math.max(1, daysBetween(p.start, p.end));
    const spent = lines.filter((l) => inRange(l, p.start, p.end)).reduce((s, l) => s + l.amount, 0);
    return { start: isoDay(p.start), end: isoDay(p.end), days, spent: round2(spent), rate: round2(spent / days) };
  });

  const tomorrow = addDays(today, 1);
  const currentDays = Math.max(1, daysBetween(currentStart, today) + 1);
  const currentSpent = lines.filter((l) => inRange(l, currentStart, tomorrow)).reduce((s, l) => s + l.amount, 0);
  const current = {
    start: isoDay(currentStart),
    days: currentDays,
    spent: round2(currentSpent),
    rate: round2(currentSpent / currentDays),
  };

  let basis: SpendingRhythm['basis'];
  let dailyRate: number;
  let low: number;
  let high: number;
  let baseLines: RhythmLine[];

  let usual: SpendingRhythm['usual'] = null;

  if (periodStats.length > 0) {
    basis = 'periods';
    const rates = periodStats.map((p) => p.spent / p.days);
    const groups = new Map<string, ReturnType<typeof groupOf>>();
    for (const p of valid) for (const l of inPeriod(p)) if (!l.occasional && (!usualIds || usualIds.has(groupOf(l).id))) groups.set(groupOf(l).id, groupOf(l));
    // Mediana del gruppo (cointestato compreso) × quota che l'utente paga ADESSO di
    // tasca sua (ultime righe): se la spesa passa sul cointestato, la stima scende.
    const recentLines = groupLines.filter((l) => l.date < tomorrow);
    const splits = new Map([...groups.keys()].map((id) => [id, recentSplit(recentLines, id)]));
    const groupDaily = new Map([...groups.keys()].map((id) => [
      id,
      splits.get(id)!.personal
        * median(valid.map((p, i) => inPeriod(p).filter((l) => groupOf(l).id === id).reduce((s, l) => s + l.amount, 0) / periodStats[i].days)),
    ]));
    dailyRate = [...groupDaily.values()].reduce((s, v) => s + v, 0);
    // La somma delle mediane può uscire dalla fascia dei periodi: la fascia la contiene.
    low = Math.min(...rates, dailyRate);
    high = Math.max(...rates, dailyRate);

    const periodDays = currentEnd
      ? Math.max(1, daysBetween(currentStart, currentEnd))
      : Math.round(median(periodStats.map((p) => p.days)));
    const usualGroups: UsualGroup[] = [...groups.values()]
      .map((g) => {
        const u = groupDaily.get(g.id)! * periodDays;
        const spent = lines.filter((l) => groupOf(l).id === g.id && inRange(l, currentStart, tomorrow)).reduce((s, l) => s + l.amount, 0);
        return { ...g, usual: round2(u), spent: round2(spent), remaining: round2(Math.max(0, u - spent)) };
      })
      .filter((g) => g.usual >= 1)
      .sort((a, b) => b.remaining - a.remaining || b.usual - a.usual);
    const allSpentNow = myAll.filter((l) => inRange(l, currentStart, tomorrow)).reduce((s, l) => s + l.amount, 0);
    usual = {
      groups: usualGroups,
      remaining: round2(usualGroups.reduce((s, g) => s + g.remaining, 0)),
      oneOffSpent: round2(allSpentNow - currentSpent),
    };
    const first = valid[0].start;
    const last = valid[valid.length - 1].end;
    baseLines = lines.filter((l) => inRange(l, first, last));
  } else if (currentDays >= MIN_CURRENT_DAYS && currentSpent > 0) {
    basis = 'current';
    dailyRate = currentSpent / currentDays;
    low = dailyRate;
    high = dailyRate;
    baseLines = lines.filter((l) => inRange(l, currentStart, tomorrow));
  } else {
    basis = 'none';
    dailyRate = 0;
    low = 0;
    high = 0;
    baseLines = [];
  }

  const baseTotal = baseLines.reduce((s, l) => s + l.amount, 0);
  const baseDays = basis === 'periods'
    ? periodStats.reduce((s, p) => s + p.days, 0)
    : basis === 'current' ? currentDays : 1;

  const shareByAccount: Record<string, number> = {};
  const byCat = new Map<string, { line: RhythmLine; total: number }>();
  for (const l of baseLines) {
    const acc = l.accountId ?? 'none';
    shareByAccount[acc] = (shareByAccount[acc] ?? 0) + l.amount;
    const key = l.categoryId ?? 'uncategorized';
    const entry = byCat.get(key);
    if (entry) entry.total += l.amount;
    else byCat.set(key, { line: l, total: l.amount });
  }
  if (baseTotal > 0) {
    for (const k of Object.keys(shareByAccount)) shareByAccount[k] = shareByAccount[k] / baseTotal;
  }
  // Con le spese di sempre la quota per conto segue DOVE si paga ADESSO ogni gruppo
  // (ultime RECENT_LINES righe personali, pesate col solito del gruppo): se la spesa
  // passa da PostePay a un'altra carta, la stima si sposta subito, non dopo 6 periodi.
  if (basis === 'periods' && usual && usual.groups.length > 0) {
    const recentLines = groupLines.filter((l) => l.date < addDays(today, 1));
    const total = usual.groups.reduce((s, g) => s + g.usual, 0);
    const shares: Record<string, number> = {};
    for (const g of usual.groups) {
      for (const [acc, f] of Object.entries(recentSplit(recentLines, g.id).byAccount)) {
        shares[acc] = (shares[acc] ?? 0) + (g.usual / total) * f;
      }
    }
    if (total > 0 && Object.keys(shares).length > 0) {
      for (const k of Object.keys(shareByAccount)) delete shareByAccount[k];
      Object.assign(shareByAccount, shares);
    }
  }

  const topCategories: RhythmCategory[] = Array.from(byCat.values())
    .sort((a, b) => b.total - a.total)
    .slice(0, TOP_CATEGORIES)
    .map(({ line, total }) => ({
      categoryId: line.categoryId,
      name: line.categoryName,
      color: line.color,
      icon: line.icon,
      daily: round2(total / baseDays),
      share: baseTotal > 0 ? round2(total / baseTotal) : 0,
    }));

  const categoryDaily: Record<string, number> = {};
  for (const [k, { total }] of byCat) categoryDaily[k] = total / baseDays;

  return {
    basis,
    dailyRate: round2(dailyRate),
    low: round2(low),
    high: round2(high),
    periods: periodStats,
    current,
    shareByAccount,
    topCategories,
    categoryDaily,
    usual,
  };
}

// ── Caricamento dal DB ───────────────────────────────────────────────────────

// Tolleranza per riconoscere, nello storico senza fromPlannedId, una transazione
// nata da una pianificata pagata (stesso importo/tipo/descrizione, data vicina).
const LEGACY_PLANNED_MATCH_DAYS = 20;

// Natura di una spesa:
//   fixed    → generata da una ricorrente (fromRecurringId);
//   planned  → nata da una pianificata o da una rata (fromPlannedId, o ripiego
//              euristico per lo storico precedente al collegamento);
//   variable → tutto il resto (il "ritmo quotidiano").
export type ExpenseKind = 'fixed' | 'planned' | 'variable';

export interface ClassifiedExpenseLine extends RhythmLine {
  txId: string;
  description: string | null;
  kind: ExpenseKind;
}

// Spese reali nel range, alla data d'ACQUISTO (carte incluse), già espanse per
// categoria (split) e classificate. Esclusi trasferimenti e la categoria di
// sistema "Pagamento Carta" (l'addebito aggregato del ciclo: le spese vere sono
// già gli acquisti sulla carta). Fonte unica per ritmo quotidiano e analisi spese.
export async function loadClassifiedExpenses(
  userId: string,
  from: Date,
  to: Date,
  // null = tutti i conti personali (cointestati e loro carte esclusi; le
  // transazioni senza conto restano). Con una lista, esattamente quei conti: le
  // transazioni SENZA conto restano fuori di proposito (getLiquidBalance).
  // 'all' = proprio tutto (budget di un conto cointestato: filtra il chiamante).
  accountIds: string[] | null | 'all',
): Promise<ClassifiedExpenseLine[]> {
  const shared = accountIds === null ? await loadSharedIds(userId) : new Set<string>();
  const [txns, paidPlanned, plans, categories] = await Promise.all([
    prisma.transaction.findMany({
      where: {
        userId,
        type: 'EXPENSE',
        transferId: null,
        date: { gte: from, lte: to },
        ...(Array.isArray(accountIds) ? { accountId: { in: accountIds } } : {}),
        AND: [notSharedWhere(shared)],
        OR: [{ categoryId: null }, { category: { isSystem: false } }],
      },
      include: { category: true, items: { include: { category: true } } },
      orderBy: { date: 'asc' },
    }),
    prisma.plannedTransaction.findMany({
      where: {
        userId,
        type: 'EXPENSE',
        isPaid: true,
        plannedDate: { gte: addDays(from, -LEGACY_PLANNED_MATCH_DAYS), lte: addDays(to, LEGACY_PLANNED_MATCH_DAYS) },
      },
      select: { amount: true, description: true, plannedDate: true },
    }),
    prisma.installmentPlan.findMany({ where: { userId }, select: { title: true } }),
    prisma.category.findMany({ where: { userId, templateKey: { in: [...OCCASIONAL_TEMPLATE_KEYS] } }, select: { id: true } }),
  ]);
  const occasionalIds = new Set(categories.map((c) => c.id));

  // Ripiego per lo storico precedente a fromPlannedId.
  const isLegacyPlanned = (t: { amount: unknown; description: string | null; date: Date }) => {
    const desc = t.description ?? '';
    if (plans.some((p) => desc.startsWith(`${p.title} — `))) return true;
    const amount = Number(t.amount);
    return paidPlanned.some(
      (p) =>
        p.plannedDate &&
        Math.abs(Number(p.amount) - amount) < 0.005 &&
        p.description === desc &&
        Math.abs(daysBetween(p.plannedDate, t.date)) <= LEGACY_PLANNED_MATCH_DAYS,
    );
  };

  const lines: ClassifiedExpenseLine[] = [];
  for (const t of txns) {
    const kind: ExpenseKind = t.fromRecurringId
      ? 'fixed'
      : t.fromPlannedId || isLegacyPlanned(t) ? 'planned' : 'variable';
    for (const line of expandToCategoryLines(t)) {
      lines.push({
        txId: t.id,
        description: t.description,
        kind,
        date: t.date,
        amount: line.amount,
        accountId: t.accountId,
        categoryId: line.categoryId ?? null,
        categoryName: line.category?.name || 'Senza categoria',
        color: line.category?.color ?? null,
        icon: line.category?.icon ?? null,
        occasional: !!line.categoryId && occasionalIds.has(line.categoryId),
      });
    }
  }
  return lines;
}

export async function loadSpendingRhythm(
  userId: string,
  payPeriod: PayPeriodInfo,
  accountIds: string[] | null,
  now: Date = new Date(),
): Promise<SpendingRhythm> {
  const first = payPeriod.completedPeriods[0]?.start ?? payPeriod.start;
  const from = first < payPeriod.start ? first : payPeriod.start;

  const [expenses, firstTxn, activity] = await Promise.all([
    loadClassifiedExpenses(userId, from, now, accountIds),
    prisma.transaction.findFirst({ where: { userId }, orderBy: { date: 'asc' }, select: { date: true } }),
    prisma.transaction.findMany({
      where: { userId, date: { gte: from, lte: now }, ...(accountIds ? { accountId: { in: accountIds } } : {}) },
      select: { date: true },
    }),
  ]);
  // Spese dei cointestati fuori scope: solo per capire quanto di un gruppo abituale
  // ora passa da lì (marcate shared, mai contate come spesa dell'utente).
  const shared = [...(await loadSharedIds(userId))].filter((id) => !accountIds || !accountIds.includes(id));
  const sharedLines = shared.length === 0 ? [] : await loadClassifiedExpenses(userId, from, now, shared);
  const lines: RhythmLine[] = [
    ...expenses.filter((l) => l.kind === 'variable'),
    ...sharedLines.filter((l) => l.kind === 'variable').map((l) => ({ ...l, shared: true })),
  ];

  // Il primo movimento assoluto (anche fuori finestra) marca l'inizio dei dati.
  const activityDates = [...(firstTxn ? [firstTxn.date] : []), ...activity.map((t) => t.date)];
  return estimateRhythm(lines, payPeriod.completedPeriods, activityDates, payPeriod.start, now, payPeriod.nextPayday);
}
