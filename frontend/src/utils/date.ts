// Formattazione date — UNICO punto di verità per il display.
// Oggi locale fisso it; quando arriverà l'i18n della lingua, il locale verrà
// derivato dalle preferenze utente passando solo da qui (come format.ts per la
// valuta). I formati "macchina" (yyyy-MM-dd per API, chiavi React) NON passano
// di qui: usano direttamente date-fns dove servono.
import { format } from 'date-fns';
import { it } from 'date-fns/locale';

const LOCALE = it;

const toDate = (d: string | Date): Date => (d instanceof Date ? d : new Date(d));
const cap = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// 29 mag 2026
export const formatDateShort = (d: string | Date): string =>
  format(toDate(d), 'dd MMM yyyy', { locale: LOCALE });

// 29 maggio 2026
export const formatDateLong = (d: string | Date): string =>
  format(toDate(d), 'dd MMMM yyyy', { locale: LOCALE });

// Venerdì, 29 maggio 2026 (header di gruppo)
export const formatDateFull = (d: string | Date): string =>
  cap(format(toDate(d), 'EEEE, dd MMMM yyyy', { locale: LOCALE }));

// 29 mag (giorno + mese breve)
export const formatDayMonth = (d: string | Date): string =>
  format(toDate(d), 'dd MMM', { locale: LOCALE });

// 29 maggio (giorno + mese lungo, senza anno)
export const formatDayMonthLong = (d: string | Date): string =>
  format(toDate(d), 'd MMMM', { locale: LOCALE });

// venerdì (giorno della settimana, minuscolo per uso inline in una frase)
export const formatWeekday = (d: string | Date): string =>
  format(toDate(d), 'EEEE', { locale: LOCALE });

// Maggio 2026 (header mese, capitalizzato)
export const formatMonthYear = (d: string | Date): string =>
  cap(format(toDate(d), 'MMMM yyyy', { locale: LOCALE }));

// ── Cicli di fatturazione ──
// periodStart è 00:00 UTC e periodEnd 23:59:59.999 UTC: presi singolarmente
// scavallano di giorno (e quindi di mese, ai bordi) nei fusi non-UTC. Il punto
// medio sta a metà mese ed è stabile in qualsiasi fuso → mese di competenza certo.
export const cycleMidpoint = (periodStart: string | Date, periodEnd: string | Date): Date =>
  new Date((toDate(periodStart).getTime() + toDate(periodEnd).getTime()) / 2);

// Maggio 2026 — mese di competenza del ciclo (non quello di chiusura/addebito).
export const formatCycleMonth = (periodStart: string | Date, periodEnd: string | Date): string =>
  cap(format(cycleMidpoint(periodStart, periodEnd), 'MMMM yyyy', { locale: LOCALE }));

// Maggio (nome mese, capitalizzato)
export const formatMonth = (d: string | Date): string =>
  cap(format(toDate(d), 'MMMM', { locale: LOCALE }));

// mag (mese breve, per assi grafici — lowercase)
export const formatMonthShort = (d: string | Date): string =>
  format(toDate(d), 'MMM', { locale: LOCALE });

// ── Giorno della settimana (selettore ricorrenti settimanali) ──
// Le funzioni sotto fanno round-trip su stringhe 'yyyy-MM-dd' e lavorano in ora
// LOCALE (parse e output manuali) per non sfasare di un giorno tra fusi: il
// giorno selezionato e quello salvato devono coincidere sempre.

// Parsa 'yyyy-MM-dd' come mezzanotte locale (non UTC, come farebbe new Date).
const parseLocalYmd = (d: string | Date): Date => {
  if (d instanceof Date) return d;
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day);
};

const toYmd = (dt: Date): string => {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// 7 dic — da una stringa 'yyyy-MM-dd' delle API, letta come giorno locale.
export const formatApiDay = (ymd: string): string =>
  format(parseLocalYmd(ymd.slice(0, 10)), 'd MMM', { locale: LOCALE });

// "al 9 dic", ma "all'8 dic", "dall'11 dic", "l'1 dic": elisione davanti a 1, 8 e 11.
const ELIDED = { il: "l'", al: "all'", dal: "dall'" } as const;
export const withArticle = (article: keyof typeof ELIDED, ymd: string): string => {
  const elide = [1, 8, 11].includes(parseLocalYmd(ymd.slice(0, 10)).getDate());
  return `${elide ? ELIDED[article] : `${article} `}${formatApiDay(ymd)}`;
};

// Indice ISO del giorno della settimana: 0 = lunedì … 6 = domenica.
export const isoWeekdayIndex = (d: string | Date): number =>
  (parseLocalYmd(d).getDay() + 6) % 7;

// Sposta la data al giorno della settimana indicato (0=lun … 6=dom) restando
// nella stessa settimana lun-dom. Ritorna 'yyyy-MM-dd'.
export const setIsoWeekday = (d: string | Date, isoTarget: number): string => {
  const base = parseLocalYmd(d);
  base.setDate(base.getDate() + (isoTarget - isoWeekdayIndex(base)));
  return toYmd(base);
};
