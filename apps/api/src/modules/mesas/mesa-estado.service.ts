import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  EstadoMesa,
  EstadoReserva,
  EVENT_TOPICS,
  type ActualizarEstadoMesaRequestDto,
  type ActualizarEstadoMesaResponseDto,
  type DiningSessionIniciadaPayload,
  type MesaEstadoActualizadoPayload,
  type OcuparMesaResponseDto,
} from '@floor/shared';
import { resolverMeseroId } from '../../common/decorators/usuario-actual.decorator';
import { Reloj, obtenerAhoraRestaurante } from '../../common/reloj/reloj';
import { OutboxService } from '../../events/outbox.service';
import type { OutboxEventPayloadMap, OutboxRoutingKey } from '../../events/outbox.types';
import { EsperaService } from '../espera/espera.service';
import {
  tieneReservaProxima,
  VENTANA_RESERVA_PROXIMA_POR_DEFECTO_MIN,
} from './domain/reserva-proxima';
import { esTransicionManualPermitida } from './domain/transiciones-mesa';
import type { OcuparMesaDto } from './dto/ocupar-mesa.dto';
import type { MesaRegistro, ReservaProximaConflicto } from './mesa.registro';
import {
  camposOcupacionMutuamenteExcluyentes,
  esperaNoEncontradaEnOcupacion,
  mesaEnUnion,
  mesaNoDisponible,
  mesaNoEncontrada,
  reservaNoEncontradaEnOcupacion,
  reservaProximaPresente,
  sobrecupoDetectado,
  transicionEsperaInvalidaEnOcupacion,
  transicionInvalida,
  transicionReservaInvalidaEnOcupacion,
} from './mesas.errores';
import { MesasRepository } from './mesas.repository';
import { VENTANA_RESERVA_PROXIMA_MINUTOS } from './mesas.tokens';

const MS_POR_MINUTO = 60_000;

function resolverCorrelationId(correlationId?: string | null): string {
  const limpio = correlationId?.trim();
  return limpio && limpio.length > 0 ? limpio : randomUUID();
}

function construirDetallesConflictoReserva(
  conflicto: ReservaProximaConflicto,
  ventanaMinutos: number,
): Record<string, unknown> {
  const detalles: Record<string, unknown> = { ventanaMinutos };
  if (conflicto.reservaId) {
    detalles.reservaId = conflicto.reservaId;
    detalles.nombreContacto = conflicto.nombreContacto;
    detalles.horaInicio = conflicto.horaInicio;
    detalles.cantidadPersonas = conflicto.cantidadPersonas;
  }
  return detalles;
}

@Injectable()
export class MesaEstadoService {
  private readonly logger = new Logger(MesaEstadoService.name);

  constructor(
    private readonly repositorio: MesasRepository,
    @Optional() private readonly outboxService?: OutboxService,
    @Optional() private readonly reloj?: Reloj,
    @Optional()
    @Inject(VENTANA_RESERVA_PROXIMA_MINUTOS)
    private readonly ventanaMinutos: number = VENTANA_RESERVA_PROXIMA_POR_DEFECTO_MIN,
    @Optional() private readonly esperaService?: EsperaService,
  ) {}

  /**
   * BE-006 / HALL-07 · RF-005 · RF-017 · RN-01..RN-05 · RN-16 · ADR-005 · ADR-010:
   * Ocupa una mesa libre dentro de una transacción ACID con baja complejidad cognitiva.
   */
  async ocupar(
    mesaId: string,
    cuerpo: OcuparMesaDto,
    usuarioOMeseroId?: unknown,
    correlationId?: string,
  ): Promise<OcuparMesaResponseDto> {
    if (cuerpo.reservaId !== undefined && cuerpo.esperaId !== undefined) {
      throw camposOcupacionMutuamenteExcluyentes(cuerpo.reservaId, cuerpo.esperaId);
    }

    const meseroId = resolverMeseroId(usuarioOMeseroId, cuerpo.meseroId);

    return this.repositorio.enTransaccion(async (repo, tx) => {
      const mesa = await this.obtenerMesaLibreParaOcupacion(repo, mesaId);
      const advertencias: string[] = [];

      const advertenciaSobrecupo = this.verificarSobrecupo(mesa, cuerpo);
      if (advertenciaSobrecupo) {
        advertencias.push(advertenciaSobrecupo);
      }

      const ahora = this.reloj?.ahora() ?? new Date();
      const advertenciaReserva = await this.verificarReservaProximaEnOcupacion(
        repo,
        mesa,
        obtenerAhoraRestaurante(this.reloj),
        cuerpo,
      );
      if (advertenciaReserva) {
        advertencias.push(advertenciaReserva);
      }

      await this.vincularOrigenOcupacion(repo, mesa.id, cuerpo);

      const sessionId = randomUUID();
      const aplicada = await this.aplicarOcupacionEnRepositorio(repo, mesa.id, ahora, sessionId);
      if (aplicada === false) {
        throw mesaNoDisponible(mesa.id, EstadoMesa.OCUPADA);
      }

      await this.registrarAsignacionMesero(repo, mesa.id, meseroId, ahora);
      await this.encolarEventosOcupacion(
        repo,
        tx,
        mesa,
        sessionId,
        meseroId,
        cuerpo.comensales,
        ahora.toISOString(),
        resolverCorrelationId(correlationId),
      );

      return {
        mesaId: mesa.id,
        estado: EstadoMesa.OCUPADA,
        sessionId,
        ...(advertencias.length > 0 ? { advertencias } : {}),
      };
    });
  }

  /** Alias semántico de `ocupar`. */
  ocuparMesa(
    mesaId: string,
    cuerpo: OcuparMesaDto,
    usuarioOMeseroId?: unknown,
    correlationId?: string,
  ): Promise<OcuparMesaResponseDto> {
    return this.ocupar(mesaId, cuerpo, usuarioOMeseroId, correlationId);
  }

  /**
   * RF-006 · RF-007 · RF-008 · RN-06 · RN-07 · RN-15 · HALL-08 · HALL-09:
   * Cambio manual de estado físico de una mesa con trazabilidad `x-correlation-id` y
   * notificación post-commit resiliente ante fallos transitorios de lista de espera.
   */
  async actualizarEstado(
    mesaId: string,
    { estado }: ActualizarEstadoMesaRequestDto,
    correlationId?: string,
  ): Promise<ActualizarEstadoMesaResponseDto> {
    const resultado = await this.repositorio.enTransaccion(async (repo, tx) => {
      const mesa = await repo.buscarPorId(mesaId);
      if (!mesa?.activo) throw mesaNoEncontrada(mesaId);
      if (mesa.unionMesaId) throw mesaEnUnion(mesa.id);
      if (!esTransicionManualPermitida(mesa.estadoFisico, estado)) {
        throw transicionInvalida(mesa.id, mesa.estadoFisico, estado);
      }

      const aplicada = await repo.transicionarEstado(mesa.id, mesa.estadoFisico, estado);
      // Otra petición cambió la mesa entre la lectura y la escritura.
      if (!aplicada) throw transicionInvalida(mesa.id, mesa.estadoFisico, estado);

      if (this.outboxService && tx) {
        await this.outboxService.enqueue(tx, {
          routingKey: EVENT_TOPICS.MESA_ESTADO_ACTUALIZADO,
          payload: {
            mesaId: mesa.id,
            estado,
            unionId: mesa.unionMesaId,
            timestamp: (this.reloj?.ahora() ?? new Date()).toISOString(),
          },
          correlationId,
        });
      }

      return { mesaId: mesa.id, estado, capacidad: mesa.capacidad };
    });

    if (estado === EstadoMesa.LIBRE && this.esperaService) {
      await this.notificarListaEsperaSeguro(resultado.mesaId, resultado.capacidad, correlationId);
    }

    return { mesaId: resultado.mesaId, estado: resultado.estado };
  }

  private async obtenerMesaLibreParaOcupacion(
    repo: MesasRepository,
    mesaId: string,
  ): Promise<MesaRegistro> {
    const mesa = await repo.buscarPorId(mesaId);
    if (!mesa?.activo) throw mesaNoEncontrada(mesaId);
    if (mesa.unionMesaId) throw mesaEnUnion(mesa.id);
    if (mesa.estadoFisico !== EstadoMesa.LIBRE) {
      throw mesaNoDisponible(mesa.id, mesa.estadoFisico);
    }
    return mesa;
  }

  private verificarSobrecupo(mesa: MesaRegistro, cuerpo: OcuparMesaDto): string | null {
    if (cuerpo.comensales <= mesa.capacidad) {
      return null;
    }
    if (!cuerpo.forzarSobrecupo) {
      throw sobrecupoDetectado(mesa.id, cuerpo.comensales, mesa.capacidad);
    }
    return `Sobrecupo forzado: ${cuerpo.comensales} comensales superan la capacidad física de la mesa (${mesa.capacidad})`;
  }

  private async verificarReservaProximaEnOcupacion(
    repo: MesasRepository,
    mesa: MesaRegistro,
    ahoraRestaurante: Date,
    cuerpo: OcuparMesaDto,
  ): Promise<string | null> {
    const conflictoReserva = await this.evaluarReservaProxima(
      repo,
      mesa,
      ahoraRestaurante,
      cuerpo.reservaId,
    );
    if (conflictoReserva === null) {
      return null;
    }
    if (!cuerpo.forzarOcupacion) {
      throw reservaProximaPresente(
        mesa.id,
        construirDetallesConflictoReserva(conflictoReserva, this.ventanaMinutos),
      );
    }
    return `Ocupación forzada con reserva próxima confirmada en los próximos ${this.ventanaMinutos} minutos`;
  }

  private async vincularOrigenOcupacion(
    repo: MesasRepository,
    mesaId: string,
    cuerpo: OcuparMesaDto,
  ): Promise<void> {
    if (cuerpo.reservaId !== undefined) {
      await this.completarReservaAsociada(repo, cuerpo.reservaId, mesaId);
    }
    if (cuerpo.esperaId !== undefined) {
      await this.sentarEsperaAsociada(repo, cuerpo.esperaId, mesaId);
    }
  }

  private async encolarEventosOcupacion(
    repo: MesasRepository,
    tx: Prisma.TransactionClient | undefined,
    mesa: MesaRegistro,
    sessionId: string,
    meseroId: string,
    comensales: number,
    timestamp: string,
    correlationId: string,
  ): Promise<void> {
    const payloadDiningSession: DiningSessionIniciadaPayload = {
      sessionId,
      mesaId: mesa.id,
      unionId: mesa.unionMesaId,
      meseroId,
      comensales,
      numComensales: comensales,
      timestamp,
    };

    const payloadEstadoActualizado: MesaEstadoActualizadoPayload = {
      mesaId: mesa.id,
      estado: EstadoMesa.OCUPADA,
      unionId: mesa.unionMesaId,
      timestamp,
    };

    await this.persistirEventoOutbox(
      repo,
      tx,
      EVENT_TOPICS.DINING_SESSION_INICIADA,
      payloadDiningSession,
      correlationId,
    );
    await this.persistirEventoOutbox(
      repo,
      tx,
      EVENT_TOPICS.MESA_ESTADO_ACTUALIZADO,
      payloadEstadoActualizado,
      correlationId,
    );
  }

  private async notificarListaEsperaSeguro(
    mesaId: string,
    capacidad: number,
    correlationId?: string,
  ): Promise<void> {
    try {
      await this.esperaService?.notificarSiguienteCompatible(mesaId, capacidad);
    } catch (error) {
      const mensaje = error instanceof Error ? error.message : String(error);
      this.logger.error(
        JSON.stringify({
          msg: 'Fallo no bloqueante al notificar lista de espera tras liberar mesa',
          mesaId,
          capacidad,
          correlationId: correlationId ?? null,
          error: mensaje,
        }),
      );
    }
  }

  private async evaluarReservaProxima(
    repo: MesasRepository,
    mesa: MesaRegistro,
    ahora: Date,
    excluirReservaId?: string,
  ): Promise<ReservaProximaConflicto | null> {
    if (typeof mesa.tieneReservaProxima === 'boolean') {
      return mesa.tieneReservaProxima
        ? { reservaId: '', nombreContacto: '', horaInicio: '', cantidadPersonas: 0 }
        : null;
    }

    const hasta = new Date(ahora.getTime() + this.ventanaMinutos * MS_POR_MINUTO);

    if (typeof repo.buscarReservaProxima === 'function') {
      return repo.buscarReservaProxima(mesa.id, ahora, hasta, excluirReservaId);
    }

    if (typeof repo.tieneReservaProxima === 'function') {
      const tiene = Boolean(
        await repo.tieneReservaProxima(mesa.id, ahora, hasta, excluirReservaId),
      );
      return tiene
        ? { reservaId: '', nombreContacto: '', horaInicio: '', cantidadPersonas: 0 }
        : null;
    }

    if (typeof repo.reservasConfirmadasEntre === 'function') {
      const reservas = await repo.reservasConfirmadasEntre(ahora, hasta);
      const deLaMesa = (reservas ?? [])
        .filter((r) => r.mesaId === mesa.id)
        .map((r) => ({ inicio: r.inicio, estado: EstadoReserva.CONFIRMADA }));
      return tieneReservaProxima(deLaMesa, ahora, this.ventanaMinutos)
        ? { reservaId: '', nombreContacto: '', horaInicio: '', cantidadPersonas: 0 }
        : null;
    }

    return null;
  }

  private async completarReservaAsociada(
    repo: MesasRepository,
    reservaId: string,
    mesaId: string,
  ): Promise<void> {
    if (typeof repo.completarReservaEnOcupacion !== 'function') {
      return;
    }
    const resultado = await repo.completarReservaEnOcupacion(reservaId, mesaId);
    if (resultado === 'NO_EXISTE') {
      throw reservaNoEncontradaEnOcupacion(reservaId);
    }
    if (resultado === 'INVALIDA') {
      throw transicionReservaInvalidaEnOcupacion(reservaId, mesaId);
    }
  }

  private async sentarEsperaAsociada(
    repo: MesasRepository,
    esperaId: string,
    mesaId: string,
  ): Promise<void> {
    if (typeof repo.sentarEsperaEnOcupacion !== 'function') {
      return;
    }
    const resultado = await repo.sentarEsperaEnOcupacion(esperaId, mesaId);
    if (resultado === 'NO_EXISTE') {
      throw esperaNoEncontradaEnOcupacion(esperaId);
    }
    if (resultado === 'INVALIDA') {
      throw transicionEsperaInvalidaEnOcupacion(esperaId);
    }
  }

  private async registrarAsignacionMesero(
    repo: MesasRepository,
    mesaId: string,
    meseroId: string,
    ahora: Date,
  ): Promise<void> {
    if (typeof repo.registrarAsignacionEnOcupacion === 'function') {
      await repo.registrarAsignacionEnOcupacion(mesaId, meseroId, ahora);
    }
  }

  private async aplicarOcupacionEnRepositorio(
    repo: MesasRepository,
    mesaId: string,
    ahora: Date,
    sessionId: string,
  ): Promise<boolean | undefined> {
    if (typeof repo.ocuparMesa === 'function') {
      return repo.ocuparMesa(mesaId, ahora, sessionId);
    }
    if (typeof repo.transicionarEstado === 'function') {
      return repo.transicionarEstado(mesaId, EstadoMesa.LIBRE, EstadoMesa.OCUPADA);
    }
    return true;
  }

  private async persistirEventoOutbox<T extends OutboxRoutingKey>(
    repo: MesasRepository,
    tx: Prisma.TransactionClient | undefined,
    routingKey: T,
    payload: OutboxEventPayloadMap[T],
    correlationId: string,
  ): Promise<void> {
    if (this.outboxService) {
      if (tx) {
        await this.outboxService.enqueue(tx, {
          routingKey,
          payload,
          correlationId,
        });
        return;
      }
      await this.outboxService.enqueue({
        routingKey,
        payload,
        correlationId,
      });
      return;
    }

    if (typeof tx?.outboxEvento?.create === 'function') {
      await tx.outboxEvento.create({
        data: {
          routingKey,
          payload: payload as unknown as Prisma.InputJsonValue,
          correlationId,
          intentos: 0,
        },
      });
      return;
    }

    if (typeof repo.registrarEventoOutbox === 'function') {
      await repo.registrarEventoOutbox({
        routingKey,
        payload,
        correlationId,
      });
    }
  }
}
