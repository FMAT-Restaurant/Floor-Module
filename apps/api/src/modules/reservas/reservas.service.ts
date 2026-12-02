import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import {
  EVENT_TOPICS,
  EstadoReserva,
  type ActualizarReservaRequestDto,
  type ConsultarDisponibilidadQueryDto,
  type CrearReservaRequestDto,
  type CrearReservaResponseDto,
  type ListarReservasQueryDto,
  type MesaDto,
  type ReservaDto,
  type ReservaProximaAlertaPayload,
} from '@floor/shared';
import { CODIGO_ERROR } from '../../common/errors/codigos-error';
import { DomainException } from '../../common/errors/domain.exception';
import { traducirErrorPrisma } from '../../common/errors/prisma-error.translator';
import { Reloj, obtenerAhoraRestaurante } from '../../common/reloj/reloj';
import { OutboxService } from '../../events/outbox.service';
import { resolverVentanaMinutos } from '../mesas/domain/reserva-proxima';
import { aMesaDto } from '../mesas/mesa.dto.mapper';
import {
  calcularDuracionMinutos,
  calcularHoraFin,
  construirTstzRange,
  esEstadoModificable,
  validarFecha,
} from './domain/rango-reserva';
import { aCrearReservaResponseDto, aReservaDto } from './reserva.dto.mapper';
import {
  cantidadPersonasInvalida,
  mesaNoEncontradaParaReserva,
  reservaNoEncontrada,
  reservaNoModificable,
} from './reservas.errores';
import { ReservasRepository } from './reservas.repository';

const MS_POR_MINUTO = 60_000;
const TOLERANCIA_NO_SHOW_POR_DEFECTO_MIN = 15;

/**
 * HALL-14 / RN-11: interpreta `RESERVA_NO_SHOW_TOLERANCIA_MINUTOS` (entero >= 0, default 15).
 */
export function resolverToleranciaNoShowMinutos(valor: string | undefined): number {
  if (valor === undefined || valor.trim() === '') {
    return TOLERANCIA_NO_SHOW_POR_DEFECTO_MIN;
  }
  const numero = Number(valor);
  return Number.isInteger(numero) && numero >= 0 ? numero : TOLERANCIA_NO_SHOW_POR_DEFECTO_MIN;
}

export type ConsultarDisponibilidadEntrada = Partial<ConsultarDisponibilidadQueryDto> & {
  fecha: string;
  duracion?: number;
  horaInicio?: string;
  hora?: string;
  personas?: number;
  aforo?: number;
};

export type ActualizarReservaEntrada = Partial<ActualizarReservaRequestDto> & {
  hora?: string;
};

function traducirORelanzar(error: unknown): never {
  if (error instanceof DomainException) {
    throw error;
  }
  const traducido = traducirErrorPrisma(error);
  if (traducido) {
    throw traducido;
  }
  throw error;
}

@Injectable()
export class ReservasService {
  private readonly logger = new Logger(ReservasService.name);
  private readonly outbox: OutboxService;

  constructor(
    private readonly repositorio: ReservasRepository,
    @Optional() private readonly reloj: Reloj = new Reloj(),
    @Optional() outboxService?: OutboxService,
  ) {
    this.outbox = outboxService ?? new OutboxService();
  }

  /**
   * RF-012 · RN-09 · RN-10 · RNF-003: registra una nueva reserva en estado `Confirmada`.
   * Valida que `cantidadPersonas` sea > 0 y <= capacidad de la mesa activa seleccionada,
   * y que el inicio de la reserva sea en el futuro (`RN-10`).
   * La base de datos genera el `tstzrange` y aplica la restricción `EXCLUDE` (`reserva_no_solapada_excl`),
   * traduciendo cualquier solapamiento temporal a 409 `RESERVA_SOLAPADA`.
   */
  async crear(datos: CrearReservaRequestDto): Promise<CrearReservaResponseDto> {
    if (!Number.isInteger(datos.cantidadPersonas) || datos.cantidadPersonas <= 0) {
      throw cantidadPersonasInvalida(datos.mesaId, datos.cantidadPersonas, 0);
    }
    validarFecha(datos.fecha);
    const horaFin = calcularHoraFin(datos.horaInicio, datos.duracion);
    const rango = construirTstzRange(datos.fecha, datos.horaInicio, horaFin);

    if (rango.inicio.getTime() <= obtenerAhoraRestaurante(this.reloj).getTime()) {
      throw new DomainException(
        HttpStatus.BAD_REQUEST,
        CODIGO_ERROR.VALIDACION,
        'La reserva debe iniciar en el futuro',
        { fecha: datos.fecha, horaInicio: datos.horaInicio },
      );
    }

    const mesa = await this.repositorio.buscarMesaActiva(datos.mesaId);
    if (!mesa) {
      throw mesaNoEncontradaParaReserva(datos.mesaId);
    }

    if (datos.cantidadPersonas > mesa.capacidad) {
      throw cantidadPersonasInvalida(mesa.id, datos.cantidadPersonas, mesa.capacidad);
    }

    try {
      const creada = await this.repositorio.crear({
        mesaId: mesa.id,
        nombreContacto: datos.cliente.nombre,
        telefonoContacto: datos.cliente.tel,
        cantidadPersonas: datos.cantidadPersonas,
        fecha: datos.fecha,
        horaInicio: datos.horaInicio,
        horaFin,
      });
      return aCrearReservaResponseDto(creada);
    } catch (error) {
      traducirORelanzar(error);
    }
  }

  /** SPEC §5.4: lista reservas con filtros opcionales por fecha, mesaId y estado. */
  async listar(filtro: ListarReservasQueryDto = {}): Promise<ReservaDto[]> {
    if (filtro.fecha !== undefined) {
      validarFecha(filtro.fecha);
    }
    const reservas = await this.repositorio.listar(filtro);
    return reservas.map(aReservaDto);
  }

  async obtener(reservaId: string): Promise<ReservaDto> {
    const reserva = await this.repositorio.buscarPorId(reservaId);
    if (!reserva) {
      throw reservaNoEncontrada(reservaId);
    }
    return aReservaDto(reserva);
  }

  /**
   * RF-015 · SPEC §5.4: consulta mesas activas libres para la fecha, hora, duración y aforo
   * (`capacidad >= aforo` y sin reservas `Confirmada` solapadas en esa franja `tstzrange`).
   */
  async consultarDisponibilidad(query: ConsultarDisponibilidadEntrada): Promise<MesaDto[]> {
    const horaInicio = query.horaInicio ?? query.hora;
    const personas = query.personas ?? query.aforo;

    if (!horaInicio) {
      throw new DomainException(
        HttpStatus.BAD_REQUEST,
        CODIGO_ERROR.VALIDACION,
        'La hora de inicio es obligatoria',
        { errores: [{ campo: 'horaInicio', mensaje: 'La hora de inicio es obligatoria' }] },
      );
    }
    if (personas === undefined || !Number.isInteger(personas) || personas <= 0) {
      throw new DomainException(
        HttpStatus.BAD_REQUEST,
        CODIGO_ERROR.VALIDACION,
        'El aforo solicitado debe ser mayor a 0',
        { errores: [{ campo: 'personas', mensaje: 'Debe ser mayor o igual a 1' }] },
      );
    }

    validarFecha(query.fecha);
    const horaFin = calcularHoraFin(horaInicio, query.duracion ?? 0);

    const mesas = await this.repositorio.listarMesasDisponibles({
      fecha: query.fecha,
      horaInicio,
      horaFin,
      personas,
    });
    return mesas.map(aMesaDto);
  }

  /**
   * RF-013 · RF-014 · RN-09 · RN-10 · RN-11: reprograma o modifica una reserva existente.
   * Valida que la reserva esté en estado `Confirmada` y que cuando se reprograme fecha u hora,
   * el nuevo inicio sea en el futuro (`RN-10`).
   */
  async actualizar(reservaId: string, datos: ActualizarReservaEntrada): Promise<ReservaDto> {
    try {
      return await this.repositorio.enTransaccion(async (repo) => {
        const reserva = await repo.buscarPorId(reservaId);
        if (!reserva) {
          throw reservaNoEncontrada(reservaId);
        }

        if (!esEstadoModificable(reserva.estado)) {
          throw reservaNoModificable(reserva.id, reserva.estado);
        }

        const mesaDestinoId = datos.mesaId ?? reserva.mesaId;
        const cantidadPersonas = datos.cantidadPersonas ?? reserva.cantidadPersonas;
        if (!Number.isInteger(cantidadPersonas) || cantidadPersonas <= 0) {
          throw cantidadPersonasInvalida(mesaDestinoId, cantidadPersonas, 0);
        }

        const mesa = await repo.buscarMesaActiva(mesaDestinoId);
        if (!mesa) {
          throw mesaNoEncontradaParaReserva(mesaDestinoId);
        }
        if (cantidadPersonas > mesa.capacidad) {
          throw cantidadPersonasInvalida(mesa.id, cantidadPersonas, mesa.capacidad);
        }

        const fecha = datos.fecha ?? reserva.fecha;
        validarFecha(fecha);

        const horaInicio = datos.horaInicio ?? datos.hora ?? reserva.horaInicio;
        const duracion =
          datos.duracion ?? calcularDuracionMinutos(reserva.horaInicio, reserva.horaFin);
        const horaFin = calcularHoraFin(horaInicio, duracion);
        const rango = construirTstzRange(fecha, horaInicio, horaFin);

        const reprogramaFechaOHora =
          datos.fecha !== undefined || datos.horaInicio !== undefined || datos.hora !== undefined;
        if (
          reprogramaFechaOHora &&
          rango.inicio.getTime() <= obtenerAhoraRestaurante(this.reloj).getTime()
        ) {
          throw new DomainException(
            HttpStatus.BAD_REQUEST,
            CODIGO_ERROR.VALIDACION,
            'La reserva debe iniciar en el futuro',
            { fecha, horaInicio },
          );
        }

        const actualizada = await repo.actualizar(reserva.id, {
          mesaId: mesa.id,
          cantidadPersonas,
          fecha,
          horaInicio,
          horaFin,
        });

        return aReservaDto(actualizada);
      });
    } catch (error) {
      traducirORelanzar(error);
    }
  }

  /**
   * RF-014 · RN-11: cancela una reserva activa.
   * Valida que la reserva no esté ya completada o cancelada antes de transicionar a `Cancelada`.
   */
  async cancelar(reservaId: string): Promise<ReservaDto> {
    try {
      return await this.repositorio.enTransaccion(async (repo) => {
        const reserva = await repo.buscarPorId(reservaId);
        if (!reserva) {
          throw reservaNoEncontrada(reservaId);
        }

        if (!esEstadoModificable(reserva.estado)) {
          throw reservaNoModificable(reserva.id, reserva.estado);
        }

        const cancelada = await repo.actualizarEstado(reserva.id, EstadoReserva.CANCELADA);
        return aReservaDto(cancelada);
      });
    } catch (error) {
      traducirORelanzar(error);
    }
  }

  /**
   * BE-008 · RF-016 · RN-08 · RN-20: evalúa las reservas `Confirmada` con `alertaEmitida = false`
   * que inician dentro de la ventana de anticipación (`RESERVA_PROXIMA_VENTANA_MINUTOS`, default 30 min).
   * En una única transacción por reserva marca `alertaEmitida = true` y encola en Outbox el evento
   * `EVENT_TOPICS.RESERVA_PROXIMA_ALERTA` (`sala.reserva.proxima_alerta`) garantizando idempotencia.
   */
  async procesarAlertasProximas(): Promise<number> {
    const ahoraRestaurante = obtenerAhoraRestaurante(this.reloj);
    // HALL-17e: el timestamp del evento siempre debe reflejar UTC real, no la hora pared con sufijo Z
    const ahoraUtcIso = this.reloj.ahora().toISOString();
    const ventanaMinutos = resolverVentanaMinutos(process.env.RESERVA_PROXIMA_VENTANA_MINUTOS);
    const limite = new Date(ahoraRestaurante.getTime() + ventanaMinutos * MS_POR_MINUTO);

    const candidatas = await this.repositorio.listarParaAlertas(ahoraRestaurante, limite);
    const reservasProximas = candidatas.filter((reserva) => {
      if (reserva.estado !== EstadoReserva.CONFIRMADA || reserva.alertaEmitida) {
        return false;
      }
      const inicio = new Date(`${reserva.fecha}T${reserva.horaInicio}:00.000Z`);
      return inicio.getTime() >= ahoraRestaurante.getTime() && inicio.getTime() <= limite.getTime();
    });

    let emitidas = 0;

    for (const reserva of reservasProximas) {
      try {
        const inicio = new Date(`${reserva.fecha}T${reserva.horaInicio}:00.000Z`);
        const minutosRestantes = Math.max(
          0,
          Math.round((inicio.getTime() - ahoraRestaurante.getTime()) / MS_POR_MINUTO),
        );
        const payload: ReservaProximaAlertaPayload = {
          reservaId: reserva.id,
          mesaId: reserva.mesaId,
          nombreContacto: reserva.nombreContacto,
          horaInicio: reserva.horaInicio,
          minutosRestantes,
          timestamp: ahoraUtcIso,
        };

        const seEmitio = await this.repositorio.enTransaccion(async (repo, tx) => {
          const marcada = await repo.marcarAlertaEmitida(reserva.id);
          if (!marcada) {
            return false;
          }

          await this.outbox.enqueueEvent(tx, {
            routingKey: EVENT_TOPICS.RESERVA_PROXIMA_ALERTA,
            payload,
          });
          return true;
        });

        if (seEmitio) {
          emitidas += 1;
        }
      } catch (error) {
        const mensaje = error instanceof Error ? error.message : String(error);
        this.logger.error(
          JSON.stringify({
            msg: 'Error al procesar alerta de reserva próxima',
            reservaId: reserva.id,
            error: mensaje,
          }),
        );
      }
    }

    return emitidas;
  }

  /**
   * BE-008 / HALL-14 · RF-017b · RN-11 · SPEC §5.4: marca una reserva `Confirmada` como `No-show`
   * validando en servidor que haya transcurrido la tolerancia de llegada (`RESERVA_NO_SHOW_TOLERANCIA_MINUTOS`,
   * default 15 min) tras `horaInicio`.
   */
  async marcarComoNoShow(reservaId: string): Promise<ReservaDto> {
    try {
      return await this.repositorio.enTransaccion(async (repo) => {
        const reserva = await repo.buscarPorId(reservaId);
        if (!reserva) {
          throw reservaNoEncontrada(reservaId);
        }
        if (!esEstadoModificable(reserva.estado)) {
          throw reservaNoModificable(reserva.id, reserva.estado);
        }

        const toleranciaMinutos = resolverToleranciaNoShowMinutos(
          process.env.RESERVA_NO_SHOW_TOLERANCIA_MINUTOS,
        );
        const inicio = construirTstzRange(
          reserva.fecha,
          reserva.horaInicio,
          reserva.horaFin,
        ).inicio;
        const ahoraRestaurante = obtenerAhoraRestaurante(this.reloj);
        const umbralNoShowMs = inicio.getTime() + toleranciaMinutos * MS_POR_MINUTO;

        if (ahoraRestaurante.getTime() < umbralNoShowMs) {
          throw new DomainException(
            HttpStatus.CONFLICT,
            CODIGO_ERROR.TRANSICION_INVALIDA,
            `Solo se puede registrar No-show tras transcurrir ${toleranciaMinutos} minutos desde la hora de inicio`,
            {
              reservaId: reserva.id,
              fecha: reserva.fecha,
              horaInicio: reserva.horaInicio,
              toleranciaMinutos,
            },
          );
        }

        const noShow = await repo.actualizarEstado(reserva.id, EstadoReserva.NO_SHOW);
        return aReservaDto(noShow);
      });
    } catch (error) {
      traducirORelanzar(error);
    }
  }
}
