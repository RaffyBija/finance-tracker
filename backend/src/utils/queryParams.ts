// Parametri numerici da query string: mai fidarsi del client. `parseInt` lascia passare valori
// negativi (un `take` negativo di Prisma significa "tutto") e NaN (500): qui si riporta sempre
// a un intero dentro [min, max], con `def` per i valori assenti o non numerici.
export function clampInt(raw: unknown, def: number, min: number, max: number): number {
  const n = typeof raw === 'string' || typeof raw === 'number' ? parseInt(String(raw), 10) : NaN;
  const value = Number.isFinite(n) ? n : def;
  return Math.min(Math.max(value, min), max);
}

// Importo da body: numero finito, almeno 1 centesimo, sotto il tetto della colonna Decimal.
export const isPositiveAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.round(v * 100) > 0 && Math.round(v * 100) < 1e10;
