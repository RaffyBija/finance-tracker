import { describe, it, expect } from 'vitest';
import { estimateRhythm, type RhythmLine } from '../../utils/spendingRhythm';
import { buildRhythmEvents } from '../../utils/projection';
import type { AccountBalance } from '../../utils/balance';

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day, 12);
const line = (date: Date, amount: number, accountId: string | null = 'bank', cat = 'food'): RhythmLine => ({
  date, amount, accountId, categoryId: cat, categoryName: cat, color: null, icon: null,
});

// Tre periodi da 30 giorni: 300 €, 600 €, 900 € → 10, 20, 30 €/giorno.
const PERIODS = [
  { start: new Date(2026, 5, 1), end: new Date(2026, 6, 1) },
  { start: new Date(2026, 6, 1), end: new Date(2026, 6, 31) },
  { start: new Date(2026, 6, 31), end: new Date(2026, 7, 30) },
];
const NOW = new Date(2026, 8, 4, 10);

describe('estimateRhythm', () => {
  it('usa la mediana dei tassi giornalieri e la fascia min–max', () => {
    const lines = [
      line(d(2026, 6, 10), 300),
      line(d(2026, 7, 10), 600),
      line(d(2026, 8, 10), 900),
    ];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    expect(r.basis).toBe('periods');
    expect(r.periods.map((p) => p.rate)).toEqual([10, 20, 30]);
    expect(r.dailyRate).toBe(20);
    expect(r.low).toBe(10);
    expect(r.high).toBe(30);
  });

  it('ignora i periodi precedenti ai primi dati reali', () => {
    const lines = [line(d(2026, 8, 10), 900)];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 6, 31), d(2026, 8, 10)], new Date(2026, 7, 30), NOW);
    expect(r.periods).toHaveLength(1);
    expect(r.dailyRate).toBe(30);
  });

  it('ignora i periodi senza alcun movimento (app non usata), non li conta come spesa zero', () => {
    // Attività solo nel primo periodo.
    const lines = [line(d(2026, 6, 10), 300)];
    const r = estimateRhythm(lines, PERIODS, [d(2026, 5, 20), d(2026, 6, 10)], new Date(2026, 7, 30), NOW);
    expect(r.periods).toHaveLength(1);
    expect(r.dailyRate).toBe(10);
    // Un periodo con solo un'entrata (attività, ma spesa variabile zero) invece conta.
    const r2 = estimateRhythm(lines, PERIODS, [d(2026, 5, 20), d(2026, 6, 10), d(2026, 7, 5)], new Date(2026, 7, 30), NOW);
    expect(r2.periods.map((p) => p.rate)).toEqual([10, 0]);
    expect(r2.dailyRate).toBe(5);
  });

  it('senza periodi usa il periodo corrente solo con almeno 7 giorni', () => {
    const lines = [line(d(2026, 9, 2), 70)];
    const short = estimateRhythm(lines, PERIODS, [], new Date(2026, 7, 30), NOW); // 6 giorni
    expect(short.basis).toBe('none');
    expect(short.dailyRate).toBe(0);
    const long = estimateRhythm(lines, PERIODS, [], new Date(2026, 7, 29), NOW); // 7 giorni
    expect(long.basis).toBe('current');
    expect(long.dailyRate).toBe(10);
  });

  it('ripartisce la quota per conto e le categorie principali', () => {
    const lines = [
      line(d(2026, 7, 10), 450, 'bank', 'food'),
      line(d(2026, 7, 12), 150, 'cc', 'fuel'),
    ];
    const r = estimateRhythm(lines, PERIODS.slice(1, 2), [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    expect(r.shareByAccount).toEqual({ bank: 0.75, cc: 0.25 });
    expect(r.topCategories.map((c) => [c.name, c.daily, c.share])).toEqual([['food', 15, 0.75], ['fuel', 5, 0.25]]);
  });

  it('conta solo le spese di sempre: somma delle mediane per sotto-categoria, residuo del periodo in corso', () => {
    const lines = [
      // Spesa in tutti e tre i periodi: 300, 600, 900.
      line(d(2026, 6, 10), 300, 'bank', 'food'),
      line(d(2026, 7, 10), 600, 'bank', 'food'),
      line(d(2026, 8, 10), 900, 'bank', 'food'),
      // Bar in 2 periodi su 3: conta (assente al massimo in uno). 30 e 60.
      line(d(2026, 6, 12), 30, 'bank', 'bar'),
      line(d(2026, 8, 12), 60, 'bank', 'bar'),
      // Hobby una volta sola: una tantum, fuori dalla stima.
      line(d(2026, 7, 20), 1000, 'bank', 'hobby'),
      // Periodo in corso (dal 30/8): 150 di spesa e 80 di hobby.
      line(d(2026, 9, 2), 150, 'bank', 'food'),
      line(d(2026, 9, 3), 80, 'bank', 'hobby'),
    ];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW, new Date(2026, 8, 29));
    // Spesa: mediana 20/g; bar: mediana di 1, 0, 2 = 1/g → 21/g. Hobby escluso.
    expect(r.dailyRate).toBe(21);
    expect(r.periods.map((p) => p.spent)).toEqual([330, 600, 960]);
    expect(r.usual).toEqual({
      groups: [
        { id: 'food', name: 'food', color: null, icon: null, usual: 600, spent: 150, remaining: 450 },
        { id: 'bar', name: 'bar', color: null, icon: null, usual: 30, spent: 0, remaining: 30 },
      ],
      remaining: 480,
      oneOffSpent: 80,
    });
  });

  it('le categorie occasionali (regali, viaggi) non sono mai abituali, anche se ricorrono', () => {
    const gift = (l: RhythmLine) => ({ ...l, occasional: true });
    const lines = [
      line(d(2026, 6, 10), 300, 'bank', 'food'),
      line(d(2026, 7, 10), 300, 'bank', 'food'),
      line(d(2026, 8, 10), 300, 'bank', 'food'),
      gift(line(d(2026, 6, 15), 60, 'bank', 'gifts')),
      gift(line(d(2026, 7, 15), 60, 'bank', 'gifts')),
      gift(line(d(2026, 8, 15), 60, 'bank', 'gifts')),
    ];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW, new Date(2026, 8, 29));
    expect(r.periods.map((p) => p.spent)).toEqual([300, 300, 300]);
    expect(r.usual!.groups.map((g) => g.id)).toEqual(['food']);
  });

  it('le occasionali restano fuori anche con meno di 3 periodi', () => {
    const lines = [
      line(d(2026, 7, 10), 600, 'bank', 'food'),
      { ...line(d(2026, 8, 10), 300, 'cc', 'gifts'), occasional: true },
    ];
    const r = estimateRhythm(lines, PERIODS.slice(1), [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    expect(r.periods.map((p) => p.spent)).toEqual([600, 0]);
    expect(r.shareByAccount).toEqual({ bank: 1 });
  });

  it('con meno di 3 periodi non distingue le una tantum', () => {
    const lines = [line(d(2026, 7, 10), 600, 'bank', 'food'), line(d(2026, 8, 10), 300, 'bank', 'regali')];
    const r = estimateRhythm(lines, PERIODS.slice(1), [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    expect(r.periods.map((p) => p.spent)).toEqual([600, 300]);
  });
});

describe('quota per conto dalle spese recenti', () => {
  it('la spesa passata su una carta nuova pesa sulla carta, non sullo storico', () => {
    // Storico tutto su PostePay, le ultime spese su ConadCard.
    const lines = [
      line(d(2026, 6, 10), 300, 'poste'),
      line(d(2026, 7, 10), 300, 'poste'),
      line(d(2026, 8, 10), 300, 'poste'),
      line(d(2026, 8, 31), 20, 'conad'),
      line(d(2026, 9, 2), 20, 'conad'),
    ];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    // Ultime 5 righe: 2 Conad (40) + 3 PostePay (900) → la carta conta 40/940.
    expect(r.shareByAccount.conad).toBeCloseTo(40 / 940);
    expect(r.shareByAccount.poste).toBeCloseTo(900 / 940);
  });

  it('ogni gruppo usa i propri conti, pesato col suo solito', () => {
    const lines = [
      ...[6, 7, 8].map((m) => line(d(2026, m, 10), 300, 'poste', 'bar')),
      ...[6, 7, 8].map((m) => line(d(2026, m, 12), 100, 'poste', 'food')),
      line(d(2026, 9, 1), 10, 'conad', 'food'),
    ];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    const sum = Object.values(r.shareByAccount).reduce((s, v) => s + v, 0);
    expect(sum).toBeCloseTo(1);
    expect(r.shareByAccount.conad).toBeGreaterThan(0);
    expect(r.shareByAccount.poste).toBeGreaterThan(0.75); // bar resta tutto su PostePay
  });
});

describe('spese passate su un conto cointestato', () => {
  it('la parte pagata dal cointestato esce dalla stima e dalle quote', () => {
    const lines: RhythmLine[] = [
      line(d(2026, 6, 10), 300, 'poste'),
      line(d(2026, 7, 10), 300, 'poste'),
      line(d(2026, 8, 10), 300, 'poste'),
      // Ultime spese sulla carta del cointestato: non sono dell'utente.
      ...[1, 2, 3, 4].map((day) => ({ ...line(d(2026, 9, day), 20, 'conad'), shared: true })),
    ];
    const r = estimateRhythm(lines, PERIODS, [new Date(2026, 0, 1), ...lines.map((l) => l.date)], new Date(2026, 7, 30), NOW);
    // Ultime 5 righe: 4×20 cointestate + 300 personali → quota personale 300/380.
    expect(r.dailyRate).toBeCloseTo(10 * (300 / 380), 1);
    expect(r.shareByAccount).toEqual({ poste: 1 });
    expect(r.usual!.groups[0].spent).toBe(0); // le spese cointestate non sono «già spese» dall'utente
    expect(r.current.spent).toBe(0);
  });
});

describe('buildRhythmEvents', () => {
  const bank: AccountBalance = { id: 'bank', type: 'BANK', openingBalance: 0, billingDay: null, closingDay: null, linkedAccountId: null, balance: 1000 };
  const other: AccountBalance = { ...bank, id: 'other' };
  const cc: AccountBalance = { id: 'cc', type: 'CREDIT_CARD', openingBalance: 0, billingDay: 15, closingDay: 31, linkedAccountId: 'bank', balance: 0 };
  const start = new Date(2026, 6, 6);
  const end = new Date(2026, 7, 20, 23, 59, 59, 999);

  it('quota BANK ogni giorno da domani, quota carta nell\'addebito del ciclo', () => {
    const events = buildRhythmEvents({
      rate: 10, shareByAccount: { bank: 0.5, cc: 0.5 }, accounts: [bank, cc], scopeId: null,
      rangeStart: start, rangeEnd: end, ccEvents: [], ccAccountsForCharge: [bank, cc], now: start,
    });
    const daily = events.filter((e) => e.amount === 5);
    expect(daily).toHaveLength(45); // 7 lug → 20 ago
    expect(daily[0].date.getDate()).toBe(7);
    // Spese su carta 7–31 lug (25 gg × 5 €) → addebito 15 ago.
    const charge = events.find((e) => e.amount !== 5)!;
    expect(charge.date.getMonth()).toBe(7);
    expect(charge.date.getDate()).toBe(15);
    expect(charge.amount).toBeCloseTo(125);
  });

  it('vista per conto: solo la quota del conto e delle sue carte', () => {
    const events = buildRhythmEvents({
      rate: 10, shareByAccount: { bank: 0.2, other: 0.8 }, accounts: [bank, other], scopeId: 'bank',
      rangeStart: start, rangeEnd: new Date(2026, 6, 8, 23, 59), ccEvents: [], ccAccountsForCharge: [], now: start,
    });
    expect(events.map((e) => e.amount)).toEqual([2, 2]);
  });

  it('vista per conto: la quota delle carte archiviate collegate esce dal conto (globale invariata)', () => {
    const archivedCc = { ...cc, archived: true };
    const loose = { ...cc, id: 'loose', linkedAccountId: 'other', archived: true };
    const params = {
      rate: 10, shareByAccount: { bank: 0.2, cc: 0.3, loose: 0.1, other: 0.4 }, accounts: [bank, other, archivedCc, loose],
      rangeStart: start, rangeEnd: new Date(2026, 6, 8, 23, 59), ccEvents: [], ccAccountsForCharge: [], now: start,
    };
    expect(buildRhythmEvents({ ...params, scopeId: 'bank' }).map((e) => e.amount)).toEqual([5, 5]);
    expect(buildRhythmEvents({ ...params, scopeId: null }).map((e) => e.amount)).toEqual([10, 10]);
  });

  it('non duplica il debito già maturato del ciclo aperto', () => {
    const indebted = { ...cc, balance: -200 };
    const events = buildRhythmEvents({
      rate: 10, shareByAccount: { cc: 1 }, accounts: [bank, indebted], scopeId: null,
      rangeStart: start, rangeEnd: end, ccEvents: [], ccAccountsForCharge: [bank, indebted], now: start,
    });
    expect(events).toHaveLength(1);
    expect(events[0].amount).toBeCloseTo(250); // solo il ritmo (25 gg × 10), non i 200 già maturati
  });
});
