import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { accountsAPI } from '../api/accounts';
import { broadcastInvalidation } from '../utils/syncChannel';
import { withBudgetKeys } from '../utils/queryKeys';
import type { CreateAccountDTO, UpdateAccountDTO } from '../types';

// 'dashboard': saldo, ruolo e collegamenti dei conti cambiano la stima "Puoi spendere".
// calendar: il ruolo Cointestato cambia quali movimenti entrano nel saldo giornaliero.
const ACCOUNT_KEYS = withBudgetKeys(['accounts', 'dashboard', 'calendar']);
const ACCOUNT_DELETE_KEYS = withBudgetKeys(['accounts', 'transactions', 'dashboard', 'planned', 'recurring', 'calendar', 'billing-cycles', 'installments']);

const invalidateAccounts = (queryClient: ReturnType<typeof useQueryClient>, keys: string[]) => {
  keys.forEach((k) => queryClient.invalidateQueries({ queryKey: [k] }));
  broadcastInvalidation(keys);
};

export const useAccounts = () => {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: () => accountsAPI.getAll(),
    staleTime: 5 * 60 * 1000,
  });
};

export const useAccount = (id: string | undefined) => {
  return useQuery({
    queryKey: ['accounts', id],
    queryFn: () => accountsAPI.getById(id as string),
    enabled: !!id,
    staleTime: 60 * 1000,
  });
};

export const useBillingCycles = (accountId: string | null, enabled = true) => {
  return useQuery({
    queryKey: ['billing-cycles', accountId],
    queryFn: () => accountsAPI.getCycles(accountId as string),
    enabled: enabled && !!accountId,
    staleTime: 60 * 1000,
  });
};

export const useDefaultAccount = () => {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: () => accountsAPI.getAll(),
    staleTime: 5 * 60 * 1000,
    select: (accounts) => accounts.find((a) => a.isDefault) ?? accounts[0] ?? null,
  });
};

export const useCreateAccount = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateAccountDTO) => accountsAPI.create(data),
    onSuccess: () => invalidateAccounts(queryClient, ACCOUNT_KEYS),
  });
};

export const useUpdateAccount = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateAccountDTO }) =>
      accountsAPI.update(id, data),
    onSuccess: () => invalidateAccounts(queryClient, ACCOUNT_KEYS),
  });
};

export const useDeleteAccount = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => accountsAPI.delete(id),
    onSuccess: () => invalidateAccounts(queryClient, ACCOUNT_DELETE_KEYS),
  });
};

export const useArchivedAccounts = () => {
  return useQuery({
    queryKey: ['accounts', 'archived'],
    queryFn: () => accountsAPI.getArchived(),
    staleTime: 5 * 60 * 1000,
  });
};

export const useRestoreAccount = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => accountsAPI.restore(id),
    onSuccess: () => invalidateAccounts(queryClient, ACCOUNT_DELETE_KEYS),
  });
};

export const useSetDefaultAccount = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => accountsAPI.setDefault(id),
    onSuccess: () => invalidateAccounts(queryClient, ACCOUNT_KEYS),
  });
};

export const useCloseBillingCycle = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => accountsAPI.closeBillingCycle(accountId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['planned'] });
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
      queryClient.invalidateQueries({ queryKey: ['pending-planned'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['billing-cycles'] });
      queryClient.invalidateQueries({ queryKey: ['budget-suggestions'] });
    },
  });
};
