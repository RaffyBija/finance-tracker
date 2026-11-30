import { useQuery } from '@tanstack/react-query';
import { analyticsAPI } from '../api/analytics';
import type { ForecastSimulationInput } from '../types';

// Chiavi sotto ['dashboard'] così le mutation che già invalidano la dashboard
// (transazioni, ricorrenti, pianificate, rate) aggiornano anche stima e periodo.
// Dati dashboard → staleTime 0 + refetchOnMount (override del default globale).
export const useForecast = () => {
  return useQuery({
    queryKey: ['dashboard', 'forecast'],
    queryFn: analyticsAPI.getForecast,
    staleTime: 0,
    refetchOnMount: true,
  });
};

// Simulazione "Posso permettermelo?": sotto ['dashboard'] così le mutation la
// invalidano. Mentre ricalcola, il risultato precedente resta disponibile solo se è
// della stessa categoria (serve a non far sparire la checkbox delle solite uscite).
export const useForecastSimulation = (params: ForecastSimulationInput | null) => {
  return useQuery({
    queryKey: ['dashboard', 'forecast', 'simulate', params],
    queryFn: () => analyticsAPI.simulateForecast(params!),
    enabled: !!params,
    staleTime: 0,
    refetchOnMount: true,
    gcTime: 0,
    retry: false,
    placeholderData: (prev, prevQuery) => {
      const prevParams = prevQuery?.queryKey[3] as ForecastSimulationInput | null | undefined;
      return prevParams && prevParams.categoryId === params?.categoryId ? prev : undefined;
    },
  });
};

export const usePayPeriod = (enabled = true) => {
  return useQuery({
    queryKey: ['dashboard', 'pay-period'],
    queryFn: analyticsAPI.getPayPeriod,
    staleTime: 0,
    refetchOnMount: true,
    enabled,
  });
};

export const useSpendingAnalysis = (periods: number, mode: 'pay' | 'month') => {
  return useQuery({
    queryKey: ['dashboard', 'spending', mode, periods],
    queryFn: () => analyticsAPI.getSpending({ periods, mode }),
    staleTime: 0,
    refetchOnMount: true,
    placeholderData: (prev) => prev, // niente sfarfallio cambiando orizzonte/modalità
  });
};

export const useNetWorthNow = () => {
  return useQuery({
    queryKey: ['dashboard', 'net-worth-now'],
    queryFn: analyticsAPI.getNetWorthNow,
    staleTime: 0,
    refetchOnMount: true,
  });
};

