import { clampInt } from '../utils/queryParams';
import { normalizeProjectedRange } from '../utils/projectedRange';
import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../types';
import { analyticsCache } from '../utils/analyticsCache';
import { getAccountsWithBalances, getLiquidBalance, projectCcCharges, bankAccountScope, loadSharedIds, notSharedWhere, sharedTransferLegs, type CcEvent } from '../utils/balance';
import { expandToCategoryLines } from '../utils/categoryContributions';
import { listOccurrenceDates, countOccurrences } from '../utils/occurrences';
import { dayKey, buildProjectedPoints, buildRhythmEvents, collectProjectionEvents } from '../utils/projection';
import { loadPayPeriod, serializePayPeriod, addDays, startOfDay } from '../utils/payPeriod';
import { loadSpendingRhythm, RHYTHM_PERIODS } from '../utils/spendingRhythm';
import { Prisma } from '@prisma/client';

type ProjectedPoint = {
  date: string;
  balance: number;
  projected: boolean;
  rhythm?: number;
  bandLow?: number;
  bandHigh?: number;
};

// ── Ottieni il sommario finanziario ───────────────────────────────────────────

export const getSummary = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { startDate, endDate } = req.query;

    const dateFilter: Prisma.DateTimeFilter = {};
    if (startDate) dateFilter.gte = new Date(startDate as string);
    if (endDate)   dateFilter.lte = new Date(endDate as string);

    const where: Prisma.TransactionWhereInput = { userId, transferId: null, ...(await bankAccountScope(userId)) };
    if (Object.keys(dateFilter).length > 0) where.date = dateFilter;

    const [totalIncome, totalExpense, transactionCount, sharedLegs] = await Promise.all([
      prisma.transaction.aggregate({ where: { ...where, type: 'INCOME' }, _sum: { amount: true } }),
      prisma.transaction.aggregate({ where: { ...where, type: 'EXPENSE' }, _sum: { amount: true } }),
      prisma.transaction.count({ where }),
      sharedTransferLegs(userId, Object.keys(dateFilter).length > 0 ? dateFilter : undefined),
    ]);

    // Giroconti verso/da conti cointestati: la quota versata è un'uscita personale.
    const legSum = (type: string) => sharedLegs.filter((t) => t.type === type).reduce((s, t) => s + Number(t.amount), 0);
    const income  = Number(totalIncome._sum.amount  || 0) + legSum('INCOME');
    const expense = Number(totalExpense._sum.amount || 0) + legSum('EXPENSE');

    res.json({
      income,
      expense,
      balance: income - expense,
      transactionCount,
      period: {
        startDate: startDate || null,
        endDate:   endDate   || null,
      },
    });
  } catch (error) {
    console.error('Get summary error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Statistiche per categoria ─────────────────────────────────────────────────

export const getCategoryStats = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { startDate, endDate, type, level } = req.query;
    // Livello: macro-categorie (default, torta leggibile) o categorie foglia.
    const byMacro = level !== 'leaf';

    const dateFilter: Prisma.DateTimeFilter = {};
    if (startDate) dateFilter.gte = new Date(startDate as string);
    if (endDate)   dateFilter.lte = new Date(endDate as string);

    // Per competenza, come l'Analisi: acquisti su carta alla loro data (tutti i
    // conti), esclusi trasferimenti e categoria di sistema "Pagamento Carta".
    const where: Prisma.TransactionWhereInput = {
      userId, transferId: null,
      OR: [{ categoryId: null }, { category: { isSystem: false } }],
    };
    if (Object.keys(dateFilter).length > 0) where.date = dateFilter;
    if (type === 'INCOME' || type === 'EXPENSE') where.type = type;
    // Cointestati fuori: al loro posto la quota versata (giroconti), voce a sé.
    const shared = await loadSharedIds(userId);
    where.AND = [notSharedWhere(shared)];

    const [transactions, allCategories, sharedLegs] = await Promise.all([
      prisma.transaction.findMany({
        where,
        include: { category: true, items: { include: { category: true } } },
      }),
      prisma.category.findMany({ where: { userId }, select: { id: true, name: true, color: true, icon: true, parentId: true } }),
      sharedTransferLegs(userId, Object.keys(dateFilter).length > 0 ? dateFilter : undefined),
    ]);
    const catById = new Map(allCategories.map((c) => [c.id, c]));
    const macroOf = (id: string | null) => {
      if (!id) return null;
      const c = catById.get(id);
      return c?.parentId && catById.has(c.parentId) ? catById.get(c.parentId)! : c ?? null;
    };

    const categoryMap = new Map<string, any>();

    // Le transazioni divise (split) contribuiscono a più categorie: ogni riga
    // viene accreditata alla propria categoria, le semplici alla categoria del padre.
    transactions.forEach((t) => {
      expandToCategoryLines(t).forEach((line) => {
        const cat   = byMacro ? macroOf(line.categoryId) : line.category ?? null;
        const key   = cat?.id || 'uncategorized';
        const name  = cat?.name  || 'Senza categoria';
        const color = cat?.color || '#a8a29e';

        if (!categoryMap.has(key)) {
          categoryMap.set(key, { categoryId: cat?.id ?? null, categoryName: name, categoryColor: color, type: t.type, total: 0, count: 0 });
        }

        const stat = categoryMap.get(key);
        stat.total += line.amount;
        stat.count += 1;
      });
    });

    for (const t of sharedLegs) {
      if ((type === 'INCOME' || type === 'EXPENSE') && t.type !== type) continue;
      const key = `shared-${t.type}`;
      if (!categoryMap.has(key)) {
        categoryMap.set(key, { categoryId: null, categoryName: 'Conti cointestati', categoryColor: '#78716c', type: t.type, total: 0, count: 0 });
      }
      const stat = categoryMap.get(key);
      stat.total += Number(t.amount);
      stat.count += 1;
    }

    res.json(Array.from(categoryMap.values()).sort((a, b) => b.total - a.total));
  } catch (error) {
    console.error('Get category stats error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Transazioni recenti ───────────────────────────────────────────────────────

export const getRecentTransactions = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const limit  = clampInt(req.query.limit, 10, 1, 100);

    const transactions = await prisma.transaction.findMany({
      where: { userId, transferId: null },
      // `items` serve a TransactionRow per mostrare la ripartizione (categoria + importo).
      include: { category: true, items: { select: { id: true, amount: true, category: { select: { name: true, icon: true } } } } },
      orderBy: [
        { date: 'desc' },
        { createdAt: 'desc' },
      ],
      take: limit,
    });

    res.json(transactions);
  } catch (error) {
    console.error('Get recent transactions error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Trend mensile ─────────────────────────────────────────────────────────────

export const getMonthlyTrend = async (req: AuthRequest, res: Response) => {
  try {
    const userId      = req.userId!;
    const monthsCount = clampInt(req.query.months, 6, 1, 60);
    const cacheKey    = analyticsCache.keys.monthlyTrend(userId, `m${monthsCount}`);

    const cached = analyticsCache.get<object[]>(cacheKey);
    if (cached) return res.json(cached);

    const startDate = new Date();
    startDate.setMonth(startDate.getMonth() - monthsCount);

    const [plain, sharedLegs] = await Promise.all([
      prisma.transaction.findMany({
        where: { userId, date: { gte: startDate }, transferId: null, ...(await bankAccountScope(userId)) },
        orderBy: { date: 'asc' },
      }),
      sharedTransferLegs(userId, { gte: startDate }),
    ]);
    // Più i giroconti verso/da cointestati (quota personale versata o ripresa).
    const transactions = [...plain, ...sharedLegs];

    const monthlyData = new Map<string, any>();

    transactions.forEach((t) => {
      const d        = new Date(t.date);
      const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

      if (!monthlyData.has(monthKey)) {
        monthlyData.set(monthKey, { month: monthKey, income: 0, expense: 0, balance: 0 });
      }

      const data   = monthlyData.get(monthKey);
      const amount = Number(t.amount);

      if (t.type === 'INCOME') data.income  += amount;
      else                     data.expense += amount;

      data.balance = data.income - data.expense;
    });

    const result = Array.from(monthlyData.values());
    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get monthly trend error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// Cadenza delle ricorrenti: spostata in utils/occurrences (riusata da proiezione,
// previsione e periodo di paga). Ri-esportata qui per i chiamanti esistenti.
export { listOccurrenceDates, countOccurrences };

// ── Proiezione saldo (endpoint unificato) ─────────────────────────────────────
//
//   Accetta:
//     ?months=3                                   → da oggi ai prossimi N mesi
//     ?startDate=2025-01-01&endDate=2025-03-31    → range personalizzato

export const getProjectedBalance = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { months, startDate, endDate, accountId } = req.query;
    const scopeId = typeof accountId === 'string' && accountId ? accountId : null;

    // Chiave cache composita sui parametri della richiesta (incluso lo scope per conto)
    const paramSuffix = `${months ? `m${months}` : `${startDate}_${endDate}`}${scopeId ? `_a${scopeId}` : ''}`;
    const cacheKey    = analyticsCache.keys.projectedBalance(userId, paramSuffix);
    const cached      = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    // ── Calcola il range temporale ──
    const now   = new Date();
    let rangeStart: Date;
    let rangeEnd: Date;

    if (startDate && endDate) {
      rangeStart = new Date(startDate as string);
      rangeEnd   = new Date(endDate as string);
    } else if (months) {
      rangeStart = new Date(now);
      rangeEnd   = new Date(now);
      rangeEnd.setMonth(rangeEnd.getMonth() + parseInt(months as string));
    } else {
      return res.status(400).json({ error: 'Fornire months oppure startDate e endDate' });
    }

    // Normalizza a inizio/fine giornata e applica il tetto di durata (date non valide → 400)
    const normalized = normalizeProjectedRange(rangeStart, rangeEnd);
    if (!normalized) {
      return res.status(400).json({ error: 'Intervallo di date non valido: la data di inizio deve essere precedente a quella di fine' });
    }
    rangeStart = normalized.rangeStart;
    rangeEnd   = normalized.rangeEnd;

    // ── Saldo corrente ──
    //   Globale: liquidità reale (solo conti BANK). Per-conto (scopeId): saldo del
    //   singolo conto.
    const accounts       = await getAccountsWithBalances(userId);
    const currentBalance = scopeId
      ? (accounts.find((a) => a.id === scopeId)?.balance ?? 0)
      : await getLiquidBalance(userId, accounts);

    // ── Ricorrenti attive che si sovrappongono al range (eventualmente del solo conto) ──
    const recurringTransactions = await prisma.recurringTransaction.findMany({
      where: {
        userId,
        ...(scopeId ? { accountId: scopeId } : {}),
        isActive: true,
        startDate: { lte: rangeEnd },          // iniziate prima della fine del range
        OR: [
          { endDate: null },
          { endDate: { gte: rangeStart } },    // non ancora terminate all'inizio del range
        ],
      },
    });

    let projectedIncome  = 0;
    let projectedExpense = 0;
    let recurringCount   = 0;  // conta le occorrenze reali, non le ricorrenti

    // Conti CC: nella proiezione globale le spese addebitate su carta NON escono dalla
    // liquidità alla loro data → si raccolgono come ccEvents e confluiscono nell'addebito
    // del ciclo (projectCcCharges). Nel ramo per-conto (scopeId) la logica resta invariata.
    const ccIds = new Set(accounts.filter((a) => a.type === 'CREDIT_CARD').map((a) => a.id));
    const ccEvents: CcEvent[] = [];
    // Vista globale = denaro personale: fuori cointestati e loro carte (come collectProjectionEvents).
    const sharedIds = scopeId ? new Set<string>() : new Set(accounts.filter((a) => a.shared).map((a) => a.id));
    const isShared = (r: { accountId: string | null; ccAccountId?: string | null }) =>
      (!!r.accountId && sharedIds.has(r.accountId)) || (!!r.ccAccountId && sharedIds.has(r.ccAccountId));

    for (const rec of recurringTransactions) {
      if (isShared(rec)) continue;
      const rule = {
        frequency:  rec.frequency as 'WEEKLY' | 'MONTHLY' | 'YEARLY',
        dayOfMonth: rec.dayOfMonth,
        startDate:  rec.startDate,
        endDate:    rec.endDate,
        amount:     rec.amount,
      };

      // Ricorrente addebitata su CC (solo proiezione globale) → confluisce nel ciclo
      if (!scopeId && rec.accountId && ccIds.has(rec.accountId)) {
        const amount = Number(rec.amount);
        for (const date of listOccurrenceDates(rule, rangeStart, rangeEnd)) {
          recurringCount += 1;
          ccEvents.push({ cardId: rec.accountId, date, signed: rec.type === 'INCOME' ? -amount : amount });
        }
        continue;
      }

      const occurrences = countOccurrences(rule, rangeStart, rangeEnd);
      if (occurrences === 0) continue;  // nessuna occorrenza nel range → ignora

      recurringCount += occurrences;
      const total = Number(rec.amount) * occurrences;

      if (rec.type === 'INCOME') projectedIncome  += total;
      else                       projectedExpense += total;
    }

    // ── Transazioni pianificate non pagate nel range ──
    const plannedTransactions = await prisma.plannedTransaction.findMany({
      where: {
        userId,
        ...(scopeId ? { accountId: scopeId } : {}),
        isPaid: false,
        plannedDate: { gte: rangeStart, lte: rangeEnd },
      },
    });

    const ownPlanned = plannedTransactions.filter((p) => !isShared(p));
    let plannedCount = ownPlanned.length;

    for (const p of ownPlanned) {
      // Pianificata addebitata su CC (solo proiezione globale) → confluisce nel ciclo
      if (!scopeId && p.accountId && ccIds.has(p.accountId)) {
        const amount = Number(p.amount);
        // Filtrata per range di plannedDate a monte: mai null qui.
        ccEvents.push({ cardId: p.accountId, date: p.plannedDate!, signed: p.type === 'INCOME' ? -amount : amount });
        continue;
      }
      if (p.type === 'INCOME') projectedIncome  += Number(p.amount);
      else                     projectedExpense += Number(p.amount);
    }

    // ── Addebiti CC futuri → uscita di liquidità al billingDay del ciclo ──
    //   currentBalance esclude le CC (non è liquidità): qui re-introduciamo il debito
    //   del ciclo aperto + le spese future su CC come UNICO addebito per ciclo, così la
    //   proiezione non è ottimistica né conta due volte. Solo nella proiezione globale:
    //   per-conto BANK il debito CC non è dovuto da questo saldo.
    if (!scopeId) {
      for (const charge of projectCcCharges(accounts.filter((a) => !a.shared), ccEvents, rangeStart, rangeEnd, now)) {
        projectedExpense += charge.amount;
      }
    }

    const result = {
      currentBalance,
      projectedIncome,
      projectedExpense,
      projectedBalance: currentBalance + projectedIncome - projectedExpense,
      recurringCount,
      plannedCount,
    };
    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get projected balance error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Serie temporale dell'andamento del saldo ──────────────────────────────────
//
//   Stessa logica e stessi aggregati di getProjectedBalance, ma ritorna anche:
//     • points[] : saldo a fine giornata. Tratto "actual" (projected:false) per la
//                  storia recente ricostruita all'indietro dai movimenti reali;
//                  tratto "projected" (projected:true) dal punto "oggi" (= saldo
//                  attuale) in avanti, applicando ricorrenti + pianificate + CC.
//     • events[] : i singoli impegni futuri (dettaglio per voce).
//
//   Param: ?months=N | ?startDate=&endDate=  (+ ?accountId= scope, ?historyDays=N)

// dayKey e buildProjectedPoints vivono in utils/projection (riusati dalla
// previsione per periodo di paga); ri-esportati qui per i chiamanti esistenti.
export { buildProjectedPoints };

export const getProjectionSeries = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { months, startDate, endDate, accountId, historyDays, includeSuspended, horizon, rhythm, rhythmRate } = req.query;
    const scopeId = typeof accountId === 'string' && accountId ? accountId : null;
    const histDays = Math.min(Math.max(parseInt((historyDays as string) || '30', 10) || 30, 7), 365);
    const withSuspended = includeSuspended === 'true';
    const untilPayday = horizon === 'payday';
    const withRhythm = rhythm === 'true';
    // Override manuale del ritmo (€/giorno): sostituisce la stima, senza fascia.
    const overrideRate = typeof rhythmRate === 'string' && rhythmRate !== '' && Number.isFinite(Number(rhythmRate)) && Number(rhythmRate) >= 0
      ? Number(rhythmRate)
      : null;

    const rangeKey = untilPayday ? 'payday' : months ? `m${months}` : `${startDate}_${endDate}`;
    const paramSuffix = `${rangeKey}_h${histDays}${scopeId ? `_a${scopeId}` : ''}${withSuspended ? '_s1' : ''}${withRhythm ? `_r${overrideRate ?? ''}` : ''}`;
    const cacheKey    = analyticsCache.keys.projectionSeries(userId, paramSuffix);
    const cached      = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    // ── Range futuro (anchor → fine) ──
    const now = new Date();
    const payPeriod = await loadPayPeriod(userId, now, RHYTHM_PERIODS);
    let rangeStart: Date;
    let rangeEnd: Date;

    if (untilPayday) {
      // Fino al giorno del prossimo accredito incluso: si vede il punto più basso
      // prima dello stipendio e il salto dell'accredito.
      rangeStart = new Date(now);
      rangeEnd   = new Date(payPeriod.nextPayday);
      if (rangeEnd <= rangeStart) rangeEnd = addDays(startOfDay(now), 1);
    } else if (startDate && endDate) {
      rangeStart = new Date(startDate as string);
      rangeEnd   = new Date(endDate as string);
    } else if (months) {
      rangeStart = new Date(now);
      rangeEnd   = new Date(now);
      rangeEnd.setMonth(rangeEnd.getMonth() + parseInt(months as string));
    } else {
      return res.status(400).json({ error: 'Fornire months oppure startDate e endDate' });
    }

    rangeStart.setHours(0, 0, 0, 0);
    rangeEnd.setHours(23, 59, 59, 999);

    if (rangeStart >= rangeEnd) {
      return res.status(400).json({ error: 'La data di inizio deve essere precedente a quella di fine' });
    }

    // Tetto difensivo: nessun preset supera 24 mesi, un range custom senza
    // limite superiore lato client potrebbe altrimenti generare milioni di
    // punti giornalieri nel loop di buildProjectedPoints.
    // NB: setDate (non aritmetica in ms) per restare calendar-safe attraverso
    // il cambio ora legale, poi re-normalizza a fine giornata: rangeEnd deve
    // sempre rimanere 23:59:59.999 per coerenza con le query Prisma `lte` sotto.
    const MAX_SPAN_DAYS = 1095; // ~3 anni
    if (rangeEnd.getTime() - rangeStart.getTime() > MAX_SPAN_DAYS * 86400000) {
      const clamped = new Date(rangeStart);
      clamped.setDate(clamped.getDate() + MAX_SPAN_DAYS);
      clamped.setHours(23, 59, 59, 999);
      rangeEnd = clamped;
    }

    // ── Saldo attuale (anchor del tratto proiettato) ──
    const accounts       = await getAccountsWithBalances(userId);
    const currentBalance = scopeId
      ? (accounts.find((a) => a.id === scopeId)?.balance ?? 0)
      : await getLiquidBalance(userId, accounts);

    const {
      events, ccEvents, ccAccountsForCharge, scopedAccountIds,
      projectedIncome, projectedExpense, recurringCount, plannedCount, suspendedCount,
    } = await collectProjectionEvents({ userId, accounts, scopeId, rangeStart, rangeEnd, withSuspended, now });


    // ── Costruzione tratto PROIETTATO (dashed): un punto per ogni giorno civile ──
    events.sort((a, b) => a.date.getTime() - b.date.getTime());
    const points: ProjectedPoint[] = buildProjectedPoints(currentBalance, events, rangeStart, rangeEnd);

    // ── Ritmo quotidiano (opt-in): spesa variabile stimata sopra gli impegni noti ──
    //   Linea alternativa + fascia [ritmo basso, ritmo alto], stessi giorni della
    //   linea standard (che resta invariata).
    let rhythmResult: object | null = null;
    if (withRhythm) {
      // Globale = solo denaro personale (cointestati fuori); per-conto: tutto il conto.
      const scopeAccountIds = accounts.length > 0 ? accounts.filter((a) => scopeId || !a.shared).map((a) => a.id) : null;
      const rhythmStats = await loadSpendingRhythm(userId, payPeriod, scopeAccountIds, now);
      const appliedRate = overrideRate ?? rhythmStats.dailyRate;
      const rateEvents = (rate: number) => buildRhythmEvents({
        rate, shareByAccount: rhythmStats.shareByAccount, accounts, scopeId,
        rangeStart, rangeEnd, ccEvents, ccAccountsForCharge, now,
      });
      const central = rateEvents(appliedRate);
      const withBand = overrideRate === null && rhythmStats.high > rhythmStats.low;
      const series = (extra: typeof central) => buildProjectedPoints(currentBalance, [...events, ...extra], rangeStart, rangeEnd);
      const centralPts = series(central);
      // Ritmo ALTO → saldo più BASSO (e viceversa).
      const lowPts = withBand ? series(rateEvents(rhythmStats.high)) : centralPts;
      const highPts = withBand ? series(rateEvents(rhythmStats.low)) : centralPts;
      const r2 = (n: number) => Math.round(n * 100) / 100;
      points.forEach((p, i) => {
        p.rhythm = r2(centralPts[i].balance);
        p.bandLow = r2(lowPts[i].balance);
        p.bandHigh = r2(highPts[i].balance);
      });

      const totalEstimated = central.reduce((s, e) => s + e.amount, 0);
      // Quota del ritmo che ricade sullo scope (tutto, o il conto + carte collegate).
      const scopeShare = scopeId
        ? Object.entries(rhythmStats.shareByAccount)
            .filter(([id]) => scopedAccountIds!.includes(id))
            .reduce((s, [, share]) => s + share, 0)
        : 1;
      rhythmResult = {
        ...rhythmStats,
        appliedRate,
        override: overrideRate !== null,
        scopeDaily: Math.round(appliedRate * scopeShare * 100) / 100,
        totalEstimated: Math.round(totalEstimated * 100) / 100,
        projectedBalance: r2(centralPts[centralPts.length - 1]?.balance ?? currentBalance),
        projectedLow: r2(lowPts[lowPts.length - 1]?.balance ?? currentBalance),
        projectedHigh: r2(highPts[highPts.length - 1]?.balance ?? currentBalance),
      };
    }

    // ── Tratto ACTUAL (solid): storia recente ricostruita all'indietro ──
    const pastStart = new Date(rangeStart);
    pastStart.setDate(pastStart.getDate() - histDays);
    pastStart.setHours(0, 0, 0, 0);

    // Movimenti reali nello scope coerente col currentBalance:
    //   globale → solo conti BANK (la liquidità esclude le CC); per-conto → quel conto.
    //   NB: l'estremo superiore include il giorno dell'anchor (fine giornata), perché
    //   currentBalance comprende le transazioni di OGGI e il primo passo all'indietro
    //   sottrae proprio il netto di oggi per ottenere il saldo di ieri.
    const histEnd = new Date(rangeStart);
    histEnd.setHours(23, 59, 59, 999);
    const bankIds = accounts.filter((a) => a.type === 'BANK' && !a.shared).map((a) => a.id);
    // NB: qui NON si filtra `transferId: null`. Questa query ricostruisce il saldo
    // reale all'indietro a partire da currentBalance (getAccountsWithBalances), che
    // include i trasferimenti: per coerenza il netto storico deve includerli anch'esso.
    const histWhere: Prisma.TransactionWhereInput = {
      userId,
      date: { gte: pastStart, lte: histEnd },
    };
    if (scopeId) histWhere.accountId = scopeId;
    else if (accounts.length > 0) histWhere.accountId = { in: bankIds };

    const histTx = await prisma.transaction.findMany({
      where: histWhere,
      select: { date: true, type: true, amount: true },
    });

    const netByDay: Record<string, number> = {};
    for (const t of histTx) {
      const k = dayKey(t.date);
      const v = Number(t.amount) * (t.type === 'INCOME' ? 1 : -1);
      netByDay[k] = (netByDay[k] ?? 0) + v;
    }

    // end-of-day(rangeStart) = currentBalance; risali indietro un giorno alla volta.
    const actualPoints: { date: string; balance: number; projected: boolean }[] = [];
    let back = currentBalance;
    const cursor = new Date(rangeStart);
    cursor.setDate(cursor.getDate() - 1);
    while (cursor >= pastStart) {
      const k = dayKey(cursor);
      // saldo a fine di "cursor" = saldo a fine del giorno successivo − netto del giorno successivo
      const nextKey = dayKey(new Date(cursor.getTime() + 86400000));
      back -= netByDay[nextKey] ?? 0;
      actualPoints.push({ date: k, balance: back, projected: false });
      cursor.setDate(cursor.getDate() - 1);
    }
    actualPoints.reverse(); // dal più vecchio al più recente

    // Nome/colore del conto per ogni evento (chip "su quale conto" nel dettaglio impegni).
    const accountInfo = new Map(
      (await prisma.account.findMany({ where: { userId }, select: { id: true, name: true, color: true, type: true } }))
        .map((a) => [a.id, a]),
    );

    const result = {
      currentBalance,
      projectedIncome,
      projectedExpense,
      projectedBalance: currentBalance + projectedIncome - projectedExpense,
      recurringCount,
      plannedCount,
      suspendedCount,
      points: [...actualPoints, ...points],
      events: events.map((e) => ({
        date: dayKey(e.date), label: e.label, amount: e.amount, type: e.type, source: e.source,
        account: (e.accountId && accountInfo.get(e.accountId)) || null,
      })),
      payPeriod: serializePayPeriod(payPeriod),
      rhythm: rhythmResult,
    };
    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get projection series error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Andamento storico del patrimonio netto (liquidità) ─────────────────────────
//
//   Diversamente da getProjectionSeries (future-looking), questa serie guarda
//   ALL'INDIETRO: ricostruisce il patrimonio netto (Σ conti BANK) a fine di ogni
//   mese passato, partendo dalla liquidità attuale (getLiquidBalance) e sottraendo
//   i movimenti avvenuti dopo ciascun fine-mese. Granularità mensile.
//
//   Il punto "corrente" coincide per costruzione con l'hero della dashboard, così
//   non c'è drift tra le due viste. I trasferimenti tra conti BANK si annullano
//   nella somma totale, quindi includerli è neutro (coerente con getLiquidBalance).

type NetWorthDelta = { date: Date | string; type: 'INCOME' | 'EXPENSE'; amount: number | string };

const round2 = (n: number): number => Math.round(n * 100) / 100;

// Ancora di un conto: il suo saldo iniziale (`openingBalance`) e QUANDO il conto
// è stato creato. `openingBalance` è un valore senza data; `createdAt` è l'unico
// timestamp che ci dice da quando quell'ancora è "reale".
type NetWorthAnchor = { openingBalance: number | string; createdAt: Date | string };

// Funzione PURA (testabile): dato il patrimonio attuale, i movimenti BANK e
// l'orizzonte in mesi, ritorna il patrimonio a fine di ciascun mese.
//
//   `anchors` (opzionale) corregge la "linea piatta fasulla" prima della nascita
//   di un conto: per i mesi precedenti al suo `createdAt` il conto non esisteva,
//   quindi il suo `openingBalance` non deve contare nel patrimonio storico. Le sue
//   transazioni sono già escluse (tutte successive a createdAt → dopo il boundary),
//   perciò basta sottrarre anche l'ancora dei conti "non ancora creati" a quel
//   fine-mese. Senza `anchors` il comportamento resta quello originale.
export const reconstructNetWorthSeries = (
  current: number,
  txns: NetWorthDelta[],
  months: number,
  now: Date,
  anchors?: NetWorthAnchor[],
): { month: string; netWorth: number }[] => {
  const deltas = txns.map((t) => ({
    time: new Date(t.date).getTime(),
    v: Number(t.amount) * (t.type === 'INCOME' ? 1 : -1),
  }));
  const openings = (anchors ?? []).map((a) => ({
    time: new Date(a.createdAt).getTime(),
    ob: Number(a.openingBalance),
  }));

  const points: { month: string; netWorth: number }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    // Per il mese corrente l'estremo è "adesso" (il valore = patrimonio attuale);
    // per i mesi passati è la fine del mese.
    const boundary = i === 0
      ? now
      : new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
    const after = deltas
      .filter((x) => x.time > boundary.getTime())
      .reduce((s, x) => s + x.v, 0);
    // Ancore dei conti non ancora esistenti a questo fine-mese: vanno tolte.
    const notYetCreated = openings
      .filter((x) => x.time > boundary.getTime())
      .reduce((s, x) => s + x.ob, 0);
    points.push({ month: monthKey, netWorth: round2(current - after - notYetCreated) });
  }
  return points;
};

export const getNetWorthSeries = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const months = Math.min(Math.max(parseInt((req.query.months as string) || '12', 10) || 12, 3), 60);

    const cacheKey = analyticsCache.keys.netWorthSeries(userId, `m${months}`);
    const cached = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    const now = new Date();

    // Saldo all-time = liquidità (Σ conti BANK) da getAccountsWithBalances, che
    // somma TUTTE le transazioni senza filtro data → include anche righe datate nel
    // futuro. Lo usiamo come ancora: la ricostruzione sottrae i delta successivi a
    // ogni fine-periodo, quindi i delta DEVONO usare lo stesso universo (nessun
    // filtro su data superiore), altrimenti i mesi passati risulterebbero gonfiati
    // del netto delle righe future.
    const accounts = await getAccountsWithBalances(userId);
    const allTimeBalance = await getLiquidBalance(userId, accounts);

    // Movimenti reali dal primo mese mostrato in poi, nello scope coerente con
    // allTimeBalance: solo conti BANK (la liquidità esclude le CC); se l'utente non
    // ha conti, fallback su tutte le transazioni (come getLiquidBalance).
    const firstMonthStart = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
    firstMonthStart.setHours(0, 0, 0, 0);

    // Cointestati fuori: il patrimonio è personale (coerente con getLiquidBalance).
    const bankAccounts = accounts.filter((a) => a.type === 'BANK' && !a.shared);
    const bankIds = bankAccounts.map((a) => a.id);
    const where: Prisma.TransactionWhereInput = { userId, date: { gte: firstMonthStart } };
    // Con conti presenti filtra ai soli BANK. Se l'utente ha SOLO carte (nessun
    // BANK) bankIds è vuoto → nessun movimento conteggiato e serie costante a 0,
    // coerente con getLiquidBalance (la liquidità è 0). Senza alcun conto si cade
    // invece nel fallback all-time di getLiquidBalance, qui niente filtro account.
    if (accounts.length > 0) where.accountId = { in: bankIds };

    const txns = await prisma.transaction.findMany({
      where,
      select: { date: true, type: true, amount: true },
    });

    // Ancore per la correzione "linea piatta fasulla": openingBalance non è datato,
    // ma createdAt dice da quando il conto (e quindi la sua ancora) esiste. Per i
    // mesi precedenti la sua creazione il conto non va contato. createdAt non è in
    // AccountBalance → lookup leggero sui soli BANK.
    const bankMeta = bankIds.length === 0 ? [] : await prisma.account.findMany({
      where: { id: { in: bankIds } },
      select: { id: true, createdAt: true },
    });
    const createdById = new Map(bankMeta.map((m) => [m.id, m.createdAt]));
    const anchors = bankAccounts
      .filter((a) => createdById.has(a.id))
      .map((a) => ({ openingBalance: a.openingBalance, createdAt: createdById.get(a.id)! }));

    const points = reconstructNetWorthSeries(
      allTimeBalance,
      txns.map((t) => ({ date: t.date, type: t.type as 'INCOME' | 'EXPENSE', amount: Number(t.amount) })),
      months,
      now,
      anchors,
    );

    // Patrimonio "oggi" = punto del mese corrente: è allTimeBalance meno le righe
    // future (boundary = now), cioè ciò che si possiede realmente adesso. Coincide
    // con allTimeBalance/hero quando non esistono transazioni datate nel futuro.
    const currentNetWorth = points[points.length - 1]?.netWorth ?? round2(allTimeBalance);
    const first = points[0]?.netWorth ?? currentNetWorth;
    const change = round2(currentNetWorth - first);
    const changePct = first !== 0 ? round2((change / Math.abs(first)) * 100) : null;

    const result = { points, current: currentNetWorth, change, changePct };
    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get net worth series error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

// ── Andamento del patrimonio scomposto per conto ──────────────────────────────
//   Stessa ricostruzione all'indietro del net worth, ma per singolo conto BANK:
//   per ciascuno si parte dal suo saldo attuale e si sottraggono i suoi movimenti
//   successivi a ogni fine-mese (riuso dell'helper PURO reconstructNetWorthSeries).
//   La somma per mese coincide per costruzione con la serie aggregata netWorth.

const monthKeys = (months: number, now: Date): string[] => {
  const keys: string[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
};

export const getNetWorthByAccount = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const months = Math.min(Math.max(parseInt((req.query.months as string) || '12', 10) || 12, 3), 60);

    const cacheKey = analyticsCache.keys.netWorthByAccount(userId, `m${months}`);
    const cached = analyticsCache.get<object>(cacheKey);
    if (cached) return res.json(cached);

    const now = new Date();
    const balances = await getAccountsWithBalances(userId);
    const bankBalances = balances.filter((a) => a.type === 'BANK' && !a.shared);

    // Nome/colore (etichetta legenda) e createdAt (ancora openingBalance) non sono
    // in AccountBalance: lookup separato.
    const meta = await prisma.account.findMany({
      where: { userId, type: 'BANK' },
      select: { id: true, name: true, color: true, createdAt: true, archivedAt: true },
    });
    const metaById = new Map(meta.map((m) => [m.id, m]));

    const firstMonthStart = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
    firstMonthStart.setHours(0, 0, 0, 0);

    // Una sola query per tutti i conti BANK (come getNetWorthSeries), poi raggruppo
    // in memoria: evita un round-trip per conto.
    const bankIds = bankBalances.map((a) => a.id);
    const txns = bankIds.length === 0 ? [] : await prisma.transaction.findMany({
      where: { userId, accountId: { in: bankIds }, date: { gte: firstMonthStart } },
      select: { accountId: true, date: true, type: true, amount: true },
    });

    const txnsByAccount = new Map<string, { date: Date; type: 'INCOME' | 'EXPENSE'; amount: number }[]>();
    for (const t of txns) {
      if (!t.accountId) continue;
      const list = txnsByAccount.get(t.accountId) ?? [];
      list.push({ date: t.date, type: t.type as 'INCOME' | 'EXPENSE', amount: Number(t.amount) });
      txnsByAccount.set(t.accountId, list);
    }

    const accounts = bankBalances.map((a) => {
      const m = metaById.get(a.id);
      // Ancora del singolo conto: prima del suo createdAt non esisteva → la sua
      // serie deve valere 0 (non openingBalance). Senza meta (improbabile) si cade
      // sul comportamento originale.
      const anchors = m ? [{ openingBalance: a.openingBalance, createdAt: m.createdAt }] : undefined;
      const points = reconstructNetWorthSeries(a.balance, txnsByAccount.get(a.id) ?? [], months, now, anchors);
      // I conti archiviati restano nel grafico storico, riconoscibili dal nome.
      const name = m ? (m.archivedAt ? `${m.name} (archiviato)` : m.name) : 'Conto';
      return { id: a.id, name, color: m?.color ?? null, points };
    });

    const result = { months: monthKeys(months, now), accounts };
    analyticsCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    console.error('Get net worth by account error:', error);
    res.status(500).json({ error: 'Errore del server' });
  }
};

