import { describe, it, expect, vi } from 'vitest';

vi.mock('../../utils/prisma', () => ({ default: {} }));

import { buildProjectedPoints } from '../../utils/projection';
import { endOfDaySeries, buildStages, buildVerdict, buildRecoverable, pickDonor, pickDonorByRole, sumParts, round2, type Cap } from '../../utils/forecast';

type Ev = { date: Date; amount: number; type: 'INCOME' | 'EXPENSE'; label?: string };
const day = (n: number) => new Date(2026, 10, n);
const cap = (start: number, events: Ev[], days: number): Cap => {
  const end = day(days);
  end.setHours(23, 59, 59, 999);
  return endOfDaySeries(buildProjectedPoints(start, events, day(1), end), events);
};

describe('buildStages', () => {
  it('saldo 600, uscita 300 al giorno 5, 20 giorni → una tappa da 300', () => {
    expect(buildStages(cap(600, [{ date: day(5), amount: 300, type: 'EXPENSE' }], 20)))
      .toEqual([{ until: '2026-11-20', amount: 300 }]);
  });

  it('saldo 100, entrata 400 al giorno 10 → due tappe', () => {
    expect(buildStages(cap(100, [{ date: day(10), amount: 400, type: 'INCOME' }], 20)))
      .toEqual([{ until: '2026-11-09', amount: 100 }, { until: '2026-11-20', amount: 500 }]);
  });

  it('gli eventi di oggi contano a fine giornata (uscita prima dell\'entrata)', () => {
    const c = cap(100, [{ date: day(1), amount: 150, type: 'EXPENSE' }, { date: day(1), amount: 200, type: 'INCOME' }], 3);
    expect(c[0].balance).toBe(100);
    expect(cap(100, [{ date: day(1), amount: 150, type: 'EXPENSE' }], 3)[0].balance).toBe(-50);
  });

  it('range di un solo giorno e tappa mai negativa', () => {
    expect(buildStages(cap(100, [{ date: day(1), amount: 150, type: 'EXPENSE' }], 1)))
      .toEqual([{ until: '2026-11-01', amount: 0 }]);
  });
});

describe('buildVerdict', () => {
  const ok = cap(500, [], 5);
  const neg = cap(100, [{ date: day(3), amount: 300, type: 'EXPENSE' }], 5);
  const labelFor = () => 'Affitto';

  it('uncovered prima di tutto, con label', () => {
    expect(buildVerdict({ standard: neg, withRhythm: neg, high: neg, basis: 'none', labelFor }))
      .toEqual({ state: 'uncovered', shortfall: 200, redDate: '2026-11-03', surplus: null, blockingLabel: 'Affitto' });
  });
  it('unknown senza ritmo', () => {
    expect(buildVerdict({ standard: ok, withRhythm: neg, high: neg, basis: 'none', labelFor }).state).toBe('unknown');
  });
  it('risk / tight / ok', () => {
    expect(buildVerdict({ standard: ok, withRhythm: neg, high: neg, basis: 'periods', labelFor }))
      .toMatchObject({ state: 'risk', shortfall: 200, redDate: '2026-11-03', surplus: null });
    expect(buildVerdict({ standard: ok, withRhythm: ok, high: neg, basis: 'periods', labelFor }))
      .toMatchObject({ state: 'tight', shortfall: 0, surplus: 500 });
    expect(buildVerdict({ standard: ok, withRhythm: ok, high: ok, basis: 'current', labelFor }))
      .toEqual({ state: 'ok', shortfall: 0, redDate: null, surplus: 500, blockingLabel: null });
  });
});

describe('buildRecoverable', () => {
  const c = (id: string, parentId: string | null, nature: string | null) => ({ id, name: id, icon: null, color: null, parentId, nature });
  it('aggrega per macro DISCRETIONARY, esclude essenziali/null/< 1, prime 3', () => {
    const cats = [c('svago', null, 'DISCRETIONARY'), c('cinema', 'svago', null), c('casa', null, 'ESSENTIAL'),
      c('altro', null, null), c('a', null, 'DISCRETIONARY'), c('b', null, 'DISCRETIONARY'), c('d', null, 'DISCRETIONARY')];
    const r = buildRecoverable({ svago: 1, cinema: 2, casa: 10, altro: 10, a: 2, b: 0.5, d: 0.01, uncategorized: 9 }, cats, 10);
    expect(r.map((x) => [x.categoryId, x.expected])).toEqual([['svago', 30], ['a', 20], ['b', 5]]);
  });
});

describe('pickDonor', () => {
  it('sceglie il minimo più alto che copre', () => {
    expect(pickDonor([{ id: 'a', name: 'A', min: 50 }, { id: 'b', name: 'B', min: 200 }, { id: 'c', name: 'C', min: 120 }], 100))
      .toEqual({ id: 'b', name: 'B' });
    expect(pickDonor([{ id: 'a', name: 'A', min: 50 }], 100)).toBeNull();
  });
});

describe('gruppi per uso del conto', () => {
  it('sumParts somma le serie giorno per giorno e concatena gli eventi', () => {
    const part = (b: number[], expense: number) => {
      const cap = b.map((balance, i) => ({ date: `d${i}`, balance }));
      return { standard: cap, withRhythm: cap, high: cap, rhythmTotal: 1, income: 0, expense, events: [expense] };
    };
    const sum = sumParts([{ date: 'd0', balance: 9 }, { date: 'd1', balance: 9 }], [part([424.25, 424.25], 0), part([3.8, 83.8], 5)]);
    expect(sum.standard.map((p) => round2(p.balance))).toEqual([428.05, 508.05]);
    expect(sum).toMatchObject({ rhythmTotal: 2, expense: 5, events: [0, 5] });
    expect(sumParts([{ date: 'd0', balance: 9 }], []).standard).toEqual([{ date: 'd0', balance: 0 }]);
  });

  it('pickDonorByRole: prima la fascia di ruolo, mai sé stesso', () => {
    const c = [
      { id: 'I', name: 'Intesa', role: 'INCOME_BILLS' as const, min: 500 },
      { id: 'P', name: 'PostePay', role: 'SPENDING' as const, min: 100 },
      { id: 'K', name: 'Contanti', role: 'SPENDING' as const, min: 60 },
      { id: 'S', name: 'Salvadanaio', role: 'SAVINGS' as const, min: 300 },
    ];
    expect(pickDonorByRole(c, 'SPENDING', 50, new Set(['K']))?.id).toBe('P');
    expect(pickDonorByRole(c, 'SPENDING', 200, new Set(['K']))?.id).toBe('I');
    expect(pickDonorByRole(c, 'INCOME_BILLS', 200, new Set(['I']))?.id).toBe('S');
    expect(pickDonorByRole(c, 'SAVINGS', 400, new Set(['S']))?.id).toBe('I');
    // Margine e conti bills non pescano mai dai conti SPENDING.
    expect(pickDonorByRole(c, 'INCOME_BILLS', 50, new Set(['I', 'S']))).toBeNull();
    expect(pickDonorByRole(c, 'SAVINGS', 600, new Set(['S']))).toBeNull();
  });
});
