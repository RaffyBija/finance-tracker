import { dayKey } from './projection';

// ── Matematica pura della stima «Puoi spendere» ──────────────────────────────
//   Nessun DB: serie di fine giornata, tappe e verdetto (testati in
//   __tests__/utils/forecast.pure.test.ts).

export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const NEG = -0.005; // sotto questa soglia il saldo è negativo

export type Cap = { date: string; balance: number }[];
type Ev = { date: Date; amount: number; type: 'INCOME' | 'EXPENSE' };

// Serie "fine giornata" da buildProjectedPoints: il suo punto 0 è il saldo attuale
// SENZA gli eventi di oggi. A fine giornata di oggi vale il peggiore tra prima e
// dopo quegli eventi (un'entrata di oggi può arrivare dopo l'uscita).
export function endOfDaySeries(points: { date: string; balance: number }[], events: Ev[]): Cap {
  if (points.length === 0) return [];
  const today = points[0].date;
  const delta = events
    .filter((e) => dayKey(e.date) === today)
    .reduce((s, e) => s + (e.type === 'INCOME' ? e.amount : -e.amount), 0);
  const start = points[0].balance;
  return points.map((p, i) => ({ date: p.date, balance: i === 0 ? Math.min(start, start + delta) : p.balance }));
}

export const minOf = (cap: Cap): number => cap.reduce((m, p) => Math.min(m, p.balance), Infinity);
export const isNegative = (cap: Cap): boolean => minOf(cap) < NEG;
export const firstNegative = (cap: Cap): string | null => cap.find((p) => p.balance < NEG)?.date ?? null;
export const lastOf = (cap: Cap): number => (cap.length > 0 ? cap[cap.length - 1].balance : 0);

// A[d] = min(cap[k], k >= d): quanto si può spendere in tutto da oggi a d senza
// mai andare sotto zero.
export function spendableUntil(cap: Cap): number[] {
  const a = new Array<number>(cap.length);
  let m = Infinity;
  for (let i = cap.length - 1; i >= 0; i--) {
    m = Math.min(m, cap[i].balance);
    a[i] = m;
  }
  return a;
}

export const spendableAt = (cap: Cap, date: string): number => {
  const i = cap.findIndex((p) => p.date === date);
  return i < 0 ? 0 : Math.max(0, round2(spendableUntil(cap)[i]));
};

// Tappe: giorni consecutivi con lo stesso A raggruppati.
export function buildStages(cap: Cap): { until: string; amount: number }[] {
  const a = spendableUntil(cap).map(round2);
  const stages: { until: string; amount: number }[] = [];
  a.forEach((v, i) => {
    if (i + 1 < a.length && a[i + 1] === v) return;
    stages.push({ until: cap[i].date, amount: Math.max(0, v) });
  });
  return stages;
}

// Maggiore uscita nota di un giorno (per dare un nome al buco).
export function biggestExpenseLabel(events: (Ev & { label: string; source?: string })[], date: string): string | null {
  let best: { label: string; amount: number } | null = null;
  for (const e of events) {
    if (e.type !== 'EXPENSE' || e.source === 'simulated' || dayKey(e.date) !== date) continue;
    if (!best || e.amount > best.amount) best = e;
  }
  return best?.label ?? null;
}

export type VerdictState = 'ok' | 'tight' | 'risk' | 'uncovered' | 'unknown';
export type Verdict = {
  state: VerdictState;
  shortfall: number;
  redDate: string | null;
  surplus: number | null;
  blockingLabel: string | null;
};

export function buildVerdict(params: {
  standard: Cap;
  withRhythm: Cap;
  high: Cap;
  basis: 'periods' | 'current' | 'none';
  labelFor: (date: string) => string | null;
}): Verdict {
  const { standard, withRhythm, high, basis, labelFor } = params;
  const none = { shortfall: 0, redDate: null, surplus: null, blockingLabel: null };
  if (isNegative(standard)) {
    const redDate = firstNegative(standard)!;
    return { state: 'uncovered', shortfall: round2(-minOf(standard)), redDate, surplus: null, blockingLabel: labelFor(redDate) };
  }
  if (basis === 'none') return { state: 'unknown', ...none };
  if (isNegative(withRhythm)) {
    return { state: 'risk', ...none, shortfall: round2(-minOf(withRhythm)), redDate: firstNegative(withRhythm) };
  }
  return { state: isNegative(high) ? 'tight' : 'ok', ...none, surplus: round2(lastOf(withRhythm)) };
}

// Conto che può coprire un buco di `amount`: quello col minimo più alto, purché >= amount.
export function pickDonor<T extends { id: string; name: string; min: number }>(
  others: T[],
  amount: number,
): { id: string; name: string } | null {
  const best = others.filter((o) => o.min >= amount).sort((a, b) => b.min - a.min)[0];
  return best ? { id: best.id, name: best.name } : null;
}

type CatLite = { id: string; name: string; icon: string | null; color: string | null; parentId: string | null; nature: string | null };

// Spesa abituale attesa fino allo stipendio per macro-categoria DISCRETIONARY (le
// sotto-categorie ereditano dalla macro): dove si può recuperare. Prime 3, >= 1.
export function buildRecoverable(categoryDaily: Record<string, number>, categories: CatLite[], daysRemaining: number) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const byMacro = new Map<string, number>();
  for (const [id, daily] of Object.entries(categoryDaily)) {
    const c = byId.get(id);
    const macro = c?.parentId ? byId.get(c.parentId) : c;
    if (!macro || macro.nature !== 'DISCRETIONARY') continue;
    byMacro.set(macro.id, (byMacro.get(macro.id) ?? 0) + daily * daysRemaining);
  }
  return Array.from(byMacro, ([id, expected]) => {
    const m = byId.get(id)!;
    return { categoryId: id, name: m.name, icon: m.icon, color: m.color, expected: round2(expected) };
  })
    .filter((r) => r.expected >= 1)
    .sort((a, b) => b.expected - a.expected)
    .slice(0, 3);
}

// Spesa abituale attesa fino allo stipendio in una categoria e nelle sue figlie.
export const usualInCategory = (
  categoryDaily: Record<string, number>,
  categoryIds: string[],
  daysRemaining: number,
): number => round2(categoryIds.reduce((s, id) => s + (categoryDaily[id] ?? 0), 0) * daysRemaining);

// ── Gruppi di conti («Uso del conto») ────────────────────────────────────────

export type Role = 'INCOME_BILLS' | 'SPENDING' | 'SAVINGS';

// Una porzione di proiezione (un conto BANK con le sue carte, o le uscite senza
// conto): le serie si sommano giorno per giorno per ottenere quella di un gruppo.
export type Part<E = unknown> = {
  standard: Cap; withRhythm: Cap; high: Cap;
  rhythmTotal: number; income: number; expense: number; events: E[];
};

const addCap = (a: Cap, b: Cap): Cap => a.map((p, i) => ({ date: p.date, balance: p.balance + b[i].balance }));

// `dates`: serie di riferimento per le date (serve anche con zero porzioni).
export function sumParts<E>(dates: Cap, parts: Part<E>[]): Part<E> {
  const zero = dates.map((p) => ({ date: p.date, balance: 0 }));
  return parts.reduce<Part<E>>((acc, p) => ({
    standard: addCap(acc.standard, p.standard),
    withRhythm: addCap(acc.withRhythm, p.withRhythm),
    high: addCap(acc.high, p.high),
    rhythmTotal: acc.rhythmTotal + p.rhythmTotal,
    income: acc.income + p.income,
    expense: acc.expense + p.expense,
    events: [...acc.events, ...p.events],
  }), { standard: zero, withRhythm: zero, high: zero, rhythmTotal: 0, income: 0, expense: 0, events: [] });
}

// Da chi prendere i soldi, per ruolo del conto in difficoltà (il margine usa INCOME_BILLS).
// Margine e conti bills non pescano mai dai conti SPENDING: sono già mostrati come spendibili.
export const DONOR_ORDER: Record<Role, Role[]> = {
  SPENDING: ['SPENDING', 'INCOME_BILLS', 'SAVINGS'],
  INCOME_BILLS: ['INCOME_BILLS', 'SAVINGS'],
  SAVINGS: ['INCOME_BILLS', 'SPENDING', 'SAVINGS'],
};

// Prima fascia di ruolo con un donatore sufficiente; dentro la fascia pickDonor.
export function pickDonorByRole<T extends { id: string; name: string; min: number; role: Role }>(
  candidates: T[],
  forRole: Role,
  amount: number,
  exclude: Set<string>,
): { id: string; name: string } | null {
  for (const role of DONOR_ORDER[forRole]) {
    const d = pickDonor(candidates.filter((c) => c.role === role && !exclude.has(c.id)), amount);
    if (d) return d;
  }
  return null;
}
