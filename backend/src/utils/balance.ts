import type { Prisma } from '@prisma/client';
import prisma from './prisma';
import { currentCycleWindow, cycleWindowFor, effectiveClosingDay, computeCycleDebt, nextBillingDate } from './billingCycle';

export { nextBillingDate };

// ── Fonte di verità unica per i saldi ──────────────────────────────────────────
//
//   Tutta la dashboard (hero, proiezione, previsione) deve partire dallo stesso
//   "saldo attuale". La regola è:
//
//     • Conti BANK  → liquidità reale:  openingBalance + Σincome − Σexpense
//     • Carte (CC)  → debito temporaneo: −openingBalance + Σincome − Σexpense
//                     (saldo negativo durante il ciclo, NON è liquidità)
//
//   La liquidità reale = somma dei soli conti BANK, ed è esattamente il valore
//   mostrato nell'hero della dashboard (netWorth) e nella pagina Conti.

export type AccountBalance = {
  id: string;
  type: 'BANK' | 'CREDIT_CARD';
  openingBalance: number;
  billingDay: number | null;
  closingDay: number | null;
  linkedAccountId: string | null;
  balance: number;
  // Conto archiviato: incluso (lo storico e il patrimonio passano dai suoi
  // movimenti) ma escluso da viste "attive" (minimo per conto, carte del ritmo).
  archived?: boolean;
  // Conto cointestato (role SHARED) o carta collegata a uno di essi: non è denaro
  // personale. Fuori da liquidità, stime, budget personali e statistiche; contano
  // solo i giroconti verso/da questi conti (vedi sharedTransferLegs).
  shared?: boolean;
};

// Conti cointestati + carte collegate (PURA).
export function sharedIdsOf(accounts: Array<{ id: string; type: string; role?: string | null; linkedAccountId: string | null }>): Set<string> {
  const banks = new Set(accounts.filter((a) => a.type === 'BANK' && a.role === 'SHARED').map((a) => a.id));
  return new Set([
    ...banks,
    ...accounts.filter((a) => a.type === 'CREDIT_CARD' && a.linkedAccountId && banks.has(a.linkedAccountId)).map((a) => a.id),
  ]);
}

export async function loadSharedIds(userId: string): Promise<Set<string>> {
  return sharedIdsOf(await prisma.account.findMany({
    where: { userId },
    select: { id: true, type: true, role: true, linkedAccountId: true },
  }));
}

// Filtro Prisma "transazione non su un conto cointestato" (le transazioni senza
// conto restano: NOT IN su colonna nullable le scarterebbe).
export const notSharedWhere = (ids: Set<string>) =>
  ids.size === 0 ? {} : { OR: [{ accountId: null }, { accountId: { notIn: [...ids] } }] };

// Saldi calcolati per ogni conto dell'utente (stessa logica di account.controller,
// centralizzata qui per riuso).
export async function getAccountsWithBalances(userId: string): Promise<AccountBalance[]> {
  const accounts = await prisma.account.findMany({
    where: { userId },
    select: { id: true, type: true, role: true, openingBalance: true, billingDay: true, closingDay: true, linkedAccountId: true, archivedAt: true },
  });

  if (accounts.length === 0) return [];

  const accountIds = accounts.map((a) => a.id);
  const totals = await prisma.transaction.groupBy({
    by: ['accountId', 'type'],
    where: { accountId: { in: accountIds } },
    _sum: { amount: true },
  });

  const map: Record<string, { income: number; expense: number }> = {};
  for (const row of totals) {
    if (!row.accountId) continue;
    if (!map[row.accountId]) map[row.accountId] = { income: 0, expense: 0 };
    if (row.type === 'INCOME')  map[row.accountId].income  = Number(row._sum.amount ?? 0);
    if (row.type === 'EXPENSE') map[row.accountId].expense = Number(row._sum.amount ?? 0);
  }

  // Per le CC il saldo è il debito del solo ciclo OPEN corrente (finestra basata
  // su closingDay): i cicli chiusi sono già diventati pianificate, quindi non
  // vanno ricontati nel saldo carta. Una query windowed per CC (poche per utente).
  const ccDebt: Record<string, number> = {};
  await Promise.all(
    accounts
      .filter((a) => a.type === 'CREDIT_CARD')
      .map(async (a) => {
        const { periodStart, periodEnd } = currentCycleWindow(effectiveClosingDay(a));
        ccDebt[a.id] = await computeCycleDebt(a.id, periodStart, periodEnd);
      }),
  );

  const shared = sharedIdsOf(accounts);
  return accounts.map((a) => {
    const ob = Number(a.openingBalance);
    let balance: number;
    if (a.type === 'CREDIT_CARD') {
      // debito del ciclo aperto (positivo) → saldo negativo; openingBalance =
      // eventuale debito iniziale residuo non ancora assegnato a un ciclo.
      balance = -ob - (ccDebt[a.id] ?? 0);
    } else {
      const { income = 0, expense = 0 } = map[a.id] ?? {};
      balance = ob + income - expense;
    }
    return {
      id: a.id,
      type: a.type as 'BANK' | 'CREDIT_CARD',
      openingBalance: ob,
      billingDay: a.billingDay,
      closingDay: a.closingDay,
      linkedAccountId: a.linkedAccountId,
      balance,
      archived: a.archivedAt !== null,
      shared: shared.has(a.id),
    };
  });
}

// Liquidità reale = Σ conti BANK. Coincide con il netWorth dell'hero.
//
//   Fallback: se l'utente non ha ancora configurato alcun conto, le transazioni
//   non sono associate ad alcun account → si ricade sul saldo "all-time" classico
//   (Σincome − Σexpense su tutte le transazioni) per non mostrare 0.
export async function getLiquidBalance(
  userId: string,
  accounts?: AccountBalance[],
): Promise<number> {
  const accts = accounts ?? (await getAccountsWithBalances(userId));

  if (accts.length === 0) {
    const [inc, exp] = await Promise.all([
      prisma.transaction.aggregate({ where: { userId, type: 'INCOME'  }, _sum: { amount: true } }),
      prisma.transaction.aggregate({ where: { userId, type: 'EXPENSE' }, _sum: { amount: true } }),
    ]);
    return Number(inc._sum.amount || 0) - Number(exp._sum.amount || 0);
  }

  return accts
    .filter((a) => a.type !== 'CREDIT_CARD' && !a.shared)
    .reduce((sum, a) => sum + a.balance, 0);
}

// Restringe una query di Transaction ai soli conti BANK (liquidità reale/spesa
// storica): le CC ne restano fuori perché una spesa su carta non è un'uscita di
// liquidità alla sua data — confluisce nel debito del ciclo e diventa un'unica
// uscita reale solo quando il ciclo viene saldato (vedi projectCcCharges e
// syncCyclePlanned). Senza questo filtro la stessa spesa viene contata due volte:
// una come acquisto sulla CC, una come addebito aggregato quando il ciclo è pagato.
//
//   Stessa regola già applicata alla ricostruzione storica della Proiezione
//   (getProjectionSeries): nessun filtro se l'utente non ha ancora nessun conto
//   (comportamento storico "tutte le transazioni", coerente con getLiquidBalance).
//   Centralizzata qui perché va applicata in modo identico da Dashboard
//   (getSummary/getCategoryStats/getMonthlyTrend) e Calendario:
//   prima erano tre implementazioni indipendenti, spesso divergenti.
export async function bankAccountScope(userId: string): Promise<{ accountId?: { in: string[] } }> {
  const accounts = await prisma.account.findMany({
    where: { userId },
    select: { id: true, type: true, role: true },
  });
  if (accounts.length === 0) return {};
  // Cointestati esclusi: i loro movimenti non sono personali (i giroconti verso di
  // loro si aggiungono a parte con sharedTransferLegs).
  const bankIds = accounts.filter((a) => a.type === 'BANK' && a.role !== 'SHARED').map((a) => a.id);
  return { accountId: { in: bankIds } };
}

// Una spesa futura addebitata su una carta di credito (ricorrente o pianificata).
//   signed > 0  → EXPENSE (aumenta il debito del ciclo)
//   signed < 0  → INCOME/rimborso (riduce il debito del ciclo). Se il netto del ciclo
//                 scende ≤ 0 il credito NON diventa liquidità bancaria: un rimborso su
//                 carta riduce il debito, non aggiunge soldi sul conto → nessun addebito.
export type CcEvent = { cardId: string; date: Date; signed: number };

// Proietta gli addebiti futuri delle carte di credito come uscite di liquidità.
//
//   A differenza di una spesa su conto BANK (che lascia il conto alla sua data),
//   una spesa su CC confluisce nel debito del CICLO di appartenenza ed esce come
//   UNICO addebito aggregato al billingDay di quel ciclo, sul conto collegato.
//
//   Questa funzione raggruppa:
//     • il debito GIÀ maturato del ciclo aperto (da cc.balance negativo), seminato
//       sulla finestra del ciclo corrente;
//     • le spese FUTURE su CC (ccEvents), assegnate al loro ciclo via cycleWindowFor;
//   e per ogni ciclo con debito netto > 0 emette un addebito al billingDay del ciclo
//   (stessa convenzione di syncCyclePlanned → la data proiettata coincide con quella
//   del settlement reale che verrà creato). Emette solo gli addebiti la cui data
//   cade in [rangeStart, rangeEnd]. Così non c'è doppio conteggio: il ciclo aperto e
//   le spese future confluiscono nell'addebito del loro ciclo, una volta sola.
export function projectCcCharges(
  accounts: AccountBalance[],
  ccEvents: CcEvent[],
  rangeStart: Date,
  rangeEnd: Date,
  now: Date = new Date(),
): { date: Date; amount: number; cardId: string }[] {
  const cards = accounts.filter((a) => a.type === 'CREDIT_CARD');
  if (cards.length === 0) return [];

  // bucket per (carta, ciclo) → { periodEnd, debito netto }
  const buckets = new Map<string, { cardId: string; billingDay: number; periodEnd: Date; debt: number }>();

  const bucketFor = (card: AccountBalance, periodStart: Date, periodEnd: Date) => {
    const key = `${card.id}|${periodStart.toISOString()}`;
    let b = buckets.get(key);
    if (!b) {
      b = { cardId: card.id, billingDay: card.billingDay ?? 15, periodEnd, debt: 0 };
      buckets.set(key, b);
    }
    return b;
  };

  // 1. Semina il ciclo aperto col debito già maturato (cc.balance < 0).
  for (const card of cards) {
    const closingDay = effectiveClosingDay(card);
    const { periodStart, periodEnd } = currentCycleWindow(closingDay, now);
    const seed = card.balance < 0 ? -card.balance : 0;
    if (seed > 0) bucketFor(card, periodStart, periodEnd).debt += seed;
  }

  // 2. Assegna ogni spesa futura su CC al ciclo della sua data.
  const cardById = new Map(cards.map((c) => [c.id, c]));
  for (const ev of ccEvents) {
    const card = cardById.get(ev.cardId);
    if (!card) continue;
    const { periodStart, periodEnd } = cycleWindowFor(ev.date, effectiveClosingDay(card));
    bucketFor(card, periodStart, periodEnd).debt += ev.signed;
  }

  // 3. Emetti un addebito per ciclo con debito netto > 0, se il billingDay è nel range.
  //    Default billingDay 15: stessa convenzione di syncCyclePlanned, così la data
  //    proiettata coincide con quella del settlement reale che verrà creato.
  //    Edge: se billingDay == closingDay, periodEnd (23:59:59) > mezzanotte del
  //    candidato → nextBillingDate avanza al mese dopo. È coerente con syncCyclePlanned
  //    (stesso calcolo), quindi proiezione e realtà non divergono.
  const charges: { date: Date; amount: number; cardId: string }[] = [];
  for (const b of buckets.values()) {
    if (b.debt <= 0) continue;
    const dueDate = nextBillingDate(b.billingDay, b.periodEnd);
    if (dueDate >= rangeStart && dueDate <= rangeEnd) {
      charges.push({ date: dueDate, amount: b.debt, cardId: b.cardId });
    }
  }

  return charges;
}

// Giroconti tra un conto personale e uno cointestato: per l'utente sono uscite
// (quota versata) ed entrate (soldi ripresi) vere. Restituisce la gamba sul conto
// PERSONALE, con il suo tipo (EXPENSE = versamento, INCOME = prelievo).
export async function sharedTransferLegs(userId: string, dateFilter?: Prisma.DateTimeFilter) {
  const shared = await loadSharedIds(userId);
  if (shared.size === 0) return [];
  const sharedLegs = await prisma.transaction.findMany({
    where: { userId, transferId: { not: null }, accountId: { in: [...shared] }, ...(dateFilter ? { date: dateFilter } : {}) },
    select: { transferId: true },
  });
  const ids = [...new Set(sharedLegs.map((t) => t.transferId!))];
  if (ids.length === 0) return [];
  return prisma.transaction.findMany({
    where: { userId, transferId: { in: ids }, accountId: { notIn: [...shared] } },
    select: { id: true, date: true, type: true, amount: true, accountId: true, description: true },
  });
}
