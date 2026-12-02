import { EstadoMesa, EstadoReserva, EstadoEspera, EstadoUnion } from '../enums/index.js';

/**
 * @deprecated DT-07 (HALL-17): interfaz histórica en `snake_case`.
 * Usar `MesaDto` / `MesaEnVivoDto` (camelCase) exportados desde `@floor/shared`.
 */
export interface Mesa {
  id_mesa: number | string;
  numero_mesa: number;
  capacidad: number;
  zona: string;
  estado_fisico: EstadoMesa;
  id_union_mesa?: string | null;
  tiene_reserva_proxima?: boolean;
}

/**
 * @deprecated DT-07 (HALL-17): interfaz histórica en `snake_case`.
 * Usar `ReservaDto` (camelCase) exportado desde `@floor/shared`.
 */
export interface Reserva {
  id_reserva: string;
  id_mesa: number | string;
  nombre_contacto: string;
  telefono_contacto: string;
  cantidad_personas: number;
  fecha_reserva: string; // YYYY-MM-DD
  hora_inicio: string; // HH:mm
  hora_fin: string; // HH:mm
  estado: EstadoReserva;
}

/**
 * @deprecated DT-07 (HALL-17): interfaz histórica en `snake_case`.
 * Usar `AsignacionMeseroDto` (camelCase) exportado desde `@floor/shared`.
 */
export interface AsignacionMesero {
  id_asignacion: string;
  id_mesa: number | string;
  /** Identificador canónico del personal (claim sub de Auth, UUID v4). */
  id_mesero: string;
  fecha_hora_inicio: string;
  fecha_hora_fin?: string | null;
  activo: boolean;
}

/**
 * @deprecated DT-07 (HALL-17): interfaz histórica en `snake_case`.
 * Usar `EsperaDto` (camelCase) exportado desde `@floor/shared`.
 */
export interface ListaEspera {
  id_espera: string;
  nombre_cliente: string;
  telefono_contacto: string;
  cantidad_personas: number;
  hora_llegada: string;
  estado: EstadoEspera;
  id_mesa_asignada?: number | string | null;
}

/**
 * @deprecated DT-07 (HALL-17): interfaz histórica en `snake_case`.
 * Usar `UnionDto` (camelCase) exportado desde `@floor/shared`.
 */
export interface UnionMesa {
  id_union: string;
  mesas_ids: Array<number | string>;
  fecha_creacion: string;
  fecha_disolucion?: string | null;
  estado: EstadoUnion;
}
