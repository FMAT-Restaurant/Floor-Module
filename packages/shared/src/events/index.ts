import { EstadoMesa } from '../enums/index.js';

export const EVENT_TOPICS = {
  DINING_SESSION_INICIADA: 'sala.dining_session.iniciada',
  DINING_SESSION_MESERO_REASIGNADO: 'sala.dining_session.mesero_reasignado',
  MESA_ESTADO_ACTUALIZADO: 'sala.mesa.estado_actualizado',
  RESERVA_PROXIMA_ALERTA: 'sala.reserva.proxima_alerta',
} as const;

export interface EventEnvelope<T> {
  eventId: string;
  eventType: string;
  timestamp: string;
  correlationId?: string;
  data: T;
}

export interface DiningSessionIniciadaPayload {
  sessionId: string;
  mesaId?: number | string;
  unionId?: string | null;
  mesasIds?: Array<number | string>;
  meseroId: string;
  comensales: number;
  numComensales?: number;
  timestamp: string;
}

export interface DiningSessionMeseroReasignadoPayload {
  sessionId: string | null;
  mesaId: string;
  tableNumber?: number;
  previousWaiterId: string | null;
  newWaiterId: string;
  reassignedBy?: string | null;
  timestamp: string;
}

export interface MesaEstadoActualizadoPayload {
  mesaId?: number | string;
  mesasIds?: Array<number | string>;
  estado: EstadoMesa;
  unionId?: string | null;
  timestamp: string;
}

export interface ReservaProximaAlertaPayload {
  reservaId: string;
  mesaId: number | string;
  nombreContacto: string;
  horaInicio: string;
  minutosRestantes: number;
  timestamp: string;
}
