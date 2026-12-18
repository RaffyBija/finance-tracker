import { Request } from 'express';

// Estendi Request per includere userId dopo autenticazione
export interface AuthRequest extends Request {
  userId?: string;
  // Scadenza (epoch s) del token con cui è arrivata la richiesta: serve a riemettere un token
  // con la stessa durata dopo il cambio password.
  tokenExp?: number;
}

// DTO per registrazione
export interface RegisterDTO {
  email: string;
  password: string;
  name: string;
  currency?: string;
}

// DTO per login
export interface LoginDTO {
  email: string;
  password: string;
  rememberMe?: boolean;
}

// Riga di ripartizione per una transazione divisa (split)
export interface TransactionItemDTO {
  amount: number;
  categoryId?: string | null;
  description?: string | null;
}

// DTO per creare transazione
export interface CreateTransactionDTO {
  amount: number;
  type: 'INCOME' | 'EXPENSE';
  description?: string;
  date?: Date;
  categoryId?: string;
  // Se valorizzato (>= 2 righe): transazione divisa su più categorie.
  // Consentito solo per EXPENSE. La somma delle righe deve eguagliare amount.
  items?: TransactionItemDTO[];
}

// DTO per creare categoria
export interface CreateCategoryDTO {
  name: string;
  type: 'INCOME' | 'EXPENSE';
  color?: string;
  icon?: string;
  parentId?: string | null;
  nature?: 'ESSENTIAL' | 'DISCRETIONARY' | null;
}

// Response JWT
export interface JWTPayload {
  userId: string;
  email: string;
  // Versione delle sessioni dell'utente al momento dell'emissione (assente nei token vecchi = 0)
  tv?: number;
  exp?: number;
}

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    email: string;
    name: string;
    isPro: boolean;
    tourCompleted: boolean;
    currency: string;
    savingRate: number;
    salaryCategoryId?: string | null;
    payDay?: number | null;
  };
}

// Budget DTOs
export interface CreateBudgetDTO {
  name: string;
  amount: number;
  categoryId?: string;
  accountId?: string | null; // budget di un conto BANK (+ carte collegate)
  period: 'WEEKLY' | 'MONTHLY' | 'YEARLY' | 'PAY_PERIOD';
  rollover?: 'NONE' | 'SURPLUS' | 'FULL';
  startDate?: Date; // assente → inizio della finestra corrente del periodo
  endDate?: Date;
}

// Recurring Transaction DTOs
export interface CreateRecurringTransactionDTO {
  amount: number;
  type: 'INCOME' | 'EXPENSE';
  description: string;
  categoryId?: string;
  frequency: 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  dayOfMonth?: number;
  startDate: Date;
  endDate?: Date;
  isVariableAmount?: boolean;
}

// Planned Transaction DTOs
export interface CreatePlannedTransactionDTO {
  amount: number;
  type: 'INCOME' | 'EXPENSE';
  description: string;
  categoryId?: string;
  plannedDate?: string;   // assente/vuota = Sospeso (nessuna data nota)
  notes?: string;
}

// Installment Plan DTOs — piano a rate (debito/credito dilazionato)
export interface InstallmentInputDTO {
  amount: number;
  plannedDate: string | Date;
  counterparty?: string | null;
  notes?: string | null;
}

export interface CreateInstallmentPlanDTO {
  direction: 'DEBT' | 'CREDIT';
  title: string;
  notes?: string;
  categoryId?: string;
  // Rate su carta: si sceglie la CC come accountId (entrano nel ciclo come un
  // acquisto). ccAccountId è riservato alla pianificata di addebito del ciclo CC.
  accountId?: string;
  installments: InstallmentInputDTO[];
}

export interface PayInstallmentsDTO {
  plannedIds: string[];
  accountId?: string;
  date?: string | Date;
}

// Account DTOs
export interface CreateAccountDTO {
  name: string;
  type: 'BANK' | 'CREDIT_CARD';
  color?: string;
  icon?: string;
  openingBalance?: number;
  creditLimit?: number;
  creditLimitPeriod?: 'MONTHLY' | 'WEEKLY';
  billingDay?: number;
  linkedAccountId?: string;
}