import { createContext, useContext, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import type { QueryClient } from '@tanstack/react-query';
import type {
  EsperaMesaDisponiblePayload,
  MesaEstadoActualizadoPayload,
  ReservaProximaAlertaPayload,
} from '@floor/shared';
import { getSessionToken } from '../api/client';

export * from './SalaSocketProvider';

export interface SalaSocketEventMeta {
  name: string;
  timestamp: number;
}

export interface UseSalaSocketReturn {
  isConnected: boolean;
  isReconnecting: boolean;
  socket: Socket | null;
  lastEvent: SalaSocketEventMeta | null;
}

export interface UseSalaSocketOptions {
  onMesaEstadoActualizado?: (payload: MesaEstadoActualizadoPayload) => void;
  onReservaProximaAlerta?: (payload: ReservaProximaAlertaPayload) => void;
  onEsperaMesaDisponible?: (payload: EsperaMesaDisponiblePayload) => void;
}

export interface SalaSocketProviderProps {
  children?: ReactNode;
  socket?: Socket | null;
  url?: string;
  authToken?: string | null;
  autoConnect?: boolean;
  queryClient?: QueryClient;
  onMesaEstadoActualizado?: (payload: MesaEstadoActualizadoPayload) => void;
  onReservaProximaAlerta?: (payload: ReservaProximaAlertaPayload) => void;
  onEsperaMesaDisponible?: (payload: EsperaMesaDisponiblePayload) => void;
}

export const SalaSocketContext = createContext<UseSalaSocketReturn | null>(null);

function stripTrailingSlashes(str: string): string {
  let result = str;
  while (result.endsWith('/')) {
    result = result.slice(0, -1);
  }
  return result;
}

const DEFAULT_WS_BASE_URL = 'http://localhost:5174';

/**
 * HALL-01: enruta Socket.IO por el mismo origen HTTP del módulo (`nginx.conf` `:5174/socket.io/`
 * o proxy de Vite en desarrollo) para no exponer directamente el puerto `:8085` del backend.
 */
export function resolveRemoteWsOrigin(moduleUrl: string = import.meta.url): string {
  try {
    const parsed = new URL(moduleUrl);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
      return parsed.origin;
    }
  } catch {
    // Entornos sin URL HTTP válida (p. ej. file:// en Vitest)
  }
  return DEFAULT_WS_BASE_URL;
}

export function getSalaSocketUrl(customBaseUrl?: string): string {
  let base = customBaseUrl || import.meta.env.VITE_WS_URL;
  if (!base) {
    if (import.meta.env.MODE === 'test' || import.meta.env.VITE_USE_MOCKS === 'true') {
      if (typeof window !== 'undefined' && window.location?.origin) {
        base = window.location.origin;
      } else {
        base = 'http://localhost:3000';
      }
    } else {
      base = resolveRemoteWsOrigin();
    }
  }
  const cleanBase = stripTrailingSlashes(base);
  if (cleanBase.endsWith('/sala')) {
    return cleanBase;
  }
  return `${cleanBase}/sala`;
}

export function getAuthToken(): string | null {
  const token = getSessionToken();
  if (!token) return null;
  return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
}

export function useSalaSocketContext(): UseSalaSocketReturn {
  const context = useContext(SalaSocketContext);
  if (!context) {
    return {
      isConnected: false,
      isReconnecting: false,
      socket: null,
      lastEvent: null,
    };
  }
  return context;
}
