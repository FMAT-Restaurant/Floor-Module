import type { Prisma } from '@prisma/client';
import { EstadoMesa, EVENT_TOPICS } from '@floor/shared';
import { CODIGO_ERROR } from '../../common/errors/codigos-error';
import type { DomainException } from '../../common/errors/domain.exception';
import type { Reloj } from '../../common/reloj/reloj';
import type { OutboxService } from '../../events/outbox.service';
import type { AsignacionRegistro, MesaBloqueadaAsignacion } from './asignacion.registro';
import type { AsignacionesRepository } from './asignaciones.repository';
import { AsignacionesService } from './asignaciones.service';

const INICIO_PREVIO = new Date('2030-01-15T11:00:00.000Z');
const AHORA = new Date('2030-01-15T12:00:00.000Z');
const MESA_ID = 'a1000000-0000-4000-8000-000000000001';
const OTRA_MESA_ID = 'a1000000-0000-4000-8000-000000000002';
const MESERO_1 = 'b1000000-0000-4000-8000-000000000001';
const MESERO_2 = 'b1000000-0000-4000-8000-000000000002';
const GERENTE_ID = 'c1000000-0000-4000-8000-000000000004';
const SESSION_ID = '22222222-3333-4444-8555-666666666666';
const ASIGNACION_PREVIA_ID = 'f1000000-0000-4000-8000-000000000001';
const ASIGNACION_NUEVA_ID = 'f1000000-0000-4000-8000-000000000002';
const UUID_V1_INVALIDO = '11111111-1111-1111-8111-111111111111';
const TX_MOCK = { outboxEvento: { create: jest.fn() } } as unknown as Prisma.TransactionClient;

function mesaBloqueada(parcial: Partial<MesaBloqueadaAsignacion> = {}): MesaBloqueadaAsignacion {
  return {
    id: MESA_ID,
    numeroMesa: 12,
    estadoFisico: EstadoMesa.LIBRE,
    sessionActualId: null,
    unionMesaId: null,
    ...parcial,
  };
}

function asignacion(parcial: Partial<AsignacionRegistro> = {}): AsignacionRegistro {
  return {
    id: ASIGNACION_NUEVA_ID,
    mesaId: MESA_ID,
    meseroId: MESERO_1,
    fechaHoraInicio: AHORA,
    fechaHoraFin: null,
    activo: true,
    ...parcial,
  };
}

function crearRepositorio(): jest.Mocked<AsignacionesRepository> {
  const repo = {
    enTransaccion: jest.fn(
      (operacion: (r: AsignacionesRepository, tx: Prisma.TransactionClient) => Promise<unknown>) =>
        operacion(repo, TX_MOCK),
    ),
    bloquearMesaActiva: jest.fn(),
    buscarActivaPorMesa: jest.fn(),
    cerrar: jest.fn(),
    crear: jest.fn(),
    listar: jest.fn(),
  } as unknown as jest.Mocked<AsignacionesRepository>;
  return repo;
}

async function capturar(promesa: Promise<unknown>): Promise<DomainException> {
  try {
    await promesa;
  } catch (error) {
    return error as DomainException;
  }
  throw new Error('Se esperaba un rechazo');
}

describe('AsignacionesService (BE-003 · RF-010, RF-011, RN-16)', () => {
  let repositorio: jest.Mocked<AsignacionesRepository>;
  let outboxService: jest.Mocked<Pick<OutboxService, 'enqueue'>>;
  let servicio: AsignacionesService;

  beforeEach(() => {
    repositorio = crearRepositorio();
    outboxService = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const reloj = { ahora: () => AHORA } as Reloj;
    servicio = new AsignacionesService(
      repositorio,
      reloj,
      outboxService as unknown as OutboxService,
    );
  });

  describe('RF-010 · asignación inicial', () => {
    it('crea una asignación activa cuando la mesa no tenía mesero previo y no encola evento si está Libre', async () => {
      repositorio.bloquearMesaActiva.mockResolvedValue(mesaBloqueada());
      repositorio.buscarActivaPorMesa.mockResolvedValue(null);
      repositorio.crear.mockResolvedValue(asignacion());

      const resultado = await servicio.asignar(MESA_ID, { meseroId: MESERO_1 });

      expect(repositorio.enTransaccion).toHaveBeenCalledTimes(1);
      expect(repositorio.cerrar).not.toHaveBeenCalled();
      expect(outboxService.enqueue).not.toHaveBeenCalled();
      expect(repositorio.crear).toHaveBeenCalledWith({
        mesaId: MESA_ID,
        meseroId: MESERO_1,
        fechaHoraInicio: AHORA,
      });
      expect(resultado).toEqual({
        asignacionId: ASIGNACION_NUEVA_ID,
        mesaId: MESA_ID,
        meseroId: MESERO_1,
        fechaHoraInicio: AHORA.toISOString(),
        fechaHoraFin: null,
        activo: true,
      });
    });
  });

  describe('RF-011 · RN-16 · reasignación atómica', () => {
    it('cierra la asignación previa (activo=false, fechaHoraFin=ahora) ANTES de crear la nueva en la misma transacción', async () => {
      const ordenLlamadas: string[] = [];
      repositorio.bloquearMesaActiva.mockResolvedValue(mesaBloqueada());
      repositorio.buscarActivaPorMesa.mockResolvedValue(
        asignacion({
          id: ASIGNACION_PREVIA_ID,
          meseroId: MESERO_1,
          fechaHoraInicio: INICIO_PREVIO,
        }),
      );
      repositorio.cerrar.mockImplementation(async (id, fechaFin) => {
        ordenLlamadas.push('cerrar');
        return asignacion({
          id,
          meseroId: MESERO_1,
          fechaHoraInicio: INICIO_PREVIO,
          fechaHoraFin: fechaFin,
          activo: false,
        });
      });
      repositorio.crear.mockImplementation(async (datos) => {
        ordenLlamadas.push('crear');
        return asignacion({
          id: ASIGNACION_NUEVA_ID,
          mesaId: datos.mesaId,
          meseroId: datos.meseroId,
          fechaHoraInicio: datos.fechaHoraInicio,
        });
      });

      const resultado = await servicio.asignar(MESA_ID, { meseroId: MESERO_2 });

      expect(repositorio.enTransaccion).toHaveBeenCalledTimes(1);
      expect(ordenLlamadas).toEqual(['cerrar', 'crear']);
      expect(repositorio.cerrar).toHaveBeenCalledWith(ASIGNACION_PREVIA_ID, AHORA);
      expect(repositorio.crear).toHaveBeenCalledWith({
        mesaId: MESA_ID,
        meseroId: MESERO_2,
        fechaHoraInicio: AHORA,
      });
      expect(outboxService.enqueue).not.toHaveBeenCalled();
      expect(resultado.meseroId).toBe(MESERO_2);
      expect(resultado.activo).toBe(true);
      expect(resultado.fechaHoraFin).toBeNull();
    });

    it('garantiza fechaHoraFin > fechaHoraInicio si la reasignación ocurre en el mismo instante que el inicio previo', async () => {
      repositorio.bloquearMesaActiva.mockResolvedValue(mesaBloqueada());
      repositorio.buscarActivaPorMesa.mockResolvedValue(
        asignacion({
          id: ASIGNACION_PREVIA_ID,
          meseroId: MESERO_1,
          fechaHoraInicio: AHORA,
        }),
      );
      const instanteEsperado = new Date(AHORA.getTime() + 1);
      repositorio.cerrar.mockResolvedValue(
        asignacion({
          id: ASIGNACION_PREVIA_ID,
          fechaHoraInicio: AHORA,
          fechaHoraFin: instanteEsperado,
          activo: false,
        }),
      );
      repositorio.crear.mockResolvedValue(
        asignacion({
          id: ASIGNACION_NUEVA_ID,
          meseroId: MESERO_2,
          fechaHoraInicio: instanteEsperado,
        }),
      );

      await servicio.asignar(MESA_ID, { meseroId: MESERO_2 });

      expect(repositorio.cerrar).toHaveBeenCalledWith(ASIGNACION_PREVIA_ID, instanteEsperado);
      expect(repositorio.crear).toHaveBeenCalledWith({
        mesaId: MESA_ID,
        meseroId: MESERO_2,
        fechaHoraInicio: instanteEsperado,
      });
    });

    it('OBS-04 · encola sala.dining_session.mesero_reasignado en el Outbox dentro de la transacción cuando la mesa está Ocupada', async () => {
      repositorio.bloquearMesaActiva.mockResolvedValue(
        mesaBloqueada({
          estadoFisico: EstadoMesa.OCUPADA,
          sessionActualId: SESSION_ID,
        }),
      );
      repositorio.buscarActivaPorMesa.mockResolvedValue(
        asignacion({
          id: ASIGNACION_PREVIA_ID,
          meseroId: MESERO_1,
          fechaHoraInicio: INICIO_PREVIO,
        }),
      );
      repositorio.cerrar.mockResolvedValue(
        asignacion({
          id: ASIGNACION_PREVIA_ID,
          meseroId: MESERO_1,
          fechaHoraInicio: INICIO_PREVIO,
          fechaHoraFin: AHORA,
          activo: false,
        }),
      );
      repositorio.crear.mockResolvedValue(
        asignacion({
          id: ASIGNACION_NUEVA_ID,
          meseroId: MESERO_2,
          fechaHoraInicio: AHORA,
        }),
      );

      await servicio.asignar(MESA_ID, { meseroId: MESERO_2 }, GERENTE_ID, 'corr-abc-123');

      expect(outboxService.enqueue).toHaveBeenCalledTimes(1);
      expect(outboxService.enqueue).toHaveBeenCalledWith(TX_MOCK, {
        routingKey: EVENT_TOPICS.DINING_SESSION_MESERO_REASIGNADO,
        payload: {
          sessionId: SESSION_ID,
          mesaId: MESA_ID,
          tableNumber: 12,
          previousWaiterId: MESERO_1,
          newWaiterId: MESERO_2,
          reassignedBy: GERENTE_ID,
          timestamp: AHORA.toISOString(),
        },
        correlationId: 'corr-abc-123',
      });
    });

    it('OBS-04 · encola sala.dining_session.mesero_reasignado con sessionId null si la mesa está Ocupada sin sessionActualId', async () => {
      repositorio.bloquearMesaActiva.mockResolvedValue(
        mesaBloqueada({
          estadoFisico: EstadoMesa.OCUPADA,
          sessionActualId: null,
        }),
      );
      repositorio.buscarActivaPorMesa.mockResolvedValue(null);
      repositorio.crear.mockResolvedValue(asignacion({ meseroId: MESERO_2 }));

      await servicio.asignar(MESA_ID, { meseroId: MESERO_2 });

      expect(outboxService.enqueue).toHaveBeenCalledWith(TX_MOCK, {
        routingKey: EVENT_TOPICS.DINING_SESSION_MESERO_REASIGNADO,
        payload: {
          sessionId: null,
          mesaId: MESA_ID,
          tableNumber: 12,
          previousWaiterId: null,
          newWaiterId: MESERO_2,
          reassignedBy: null,
          timestamp: AHORA.toISOString(),
        },
        correlationId: undefined,
      });
    });
  });

  describe('404 MESA_NO_ENCONTRADA', () => {
    it('rechaza con 404 cuando la mesa no existe o está inactiva (activo = false)', async () => {
      repositorio.bloquearMesaActiva.mockResolvedValue(null);

      const error = await capturar(servicio.asignar(MESA_ID, { meseroId: MESERO_1 }));

      expect(error.getStatus()).toBe(404);
      expect(error.getResponse()).toMatchObject({
        statusCode: 404,
        code: CODIGO_ERROR.MESA_NO_ENCONTRADA,
        details: { mesaId: MESA_ID },
      });
      expect(repositorio.buscarActivaPorMesa).not.toHaveBeenCalled();
      expect(repositorio.crear).not.toHaveBeenCalled();
    });
  });

  describe('400 VALIDACION (SPEC §8)', () => {
    it('rechaza con 400 cuando mesaId no es un UUID válido', async () => {
      const error = await capturar(servicio.asignar('no-es-uuid', { meseroId: MESERO_1 }));

      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        statusCode: 400,
        code: CODIGO_ERROR.VALIDACION,
      });
      expect(repositorio.enTransaccion).not.toHaveBeenCalled();
    });

    it.each(['', 'mesero-1', 'no-es-uuid', UUID_V1_INVALIDO])(
      'rechaza con 400 cuando meseroId ("%s") no es un UUID v4 válido',
      async (meseroInvalido) => {
        const error = await capturar(servicio.asignar(MESA_ID, { meseroId: meseroInvalido }));

        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toMatchObject({
          statusCode: 400,
          code: CODIGO_ERROR.VALIDACION,
        });
        expect(repositorio.enTransaccion).not.toHaveBeenCalled();
      },
    );

    it('rechaza en listar con 400 cuando el filtro meseroId no es un UUID v4 válido', async () => {
      const error = await capturar(servicio.listar({ meseroId: UUID_V1_INVALIDO }));

      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        statusCode: 400,
        code: CODIGO_ERROR.VALIDACION,
      });
      expect(repositorio.listar).not.toHaveBeenCalled();
    });
  });

  describe('GET /sala/asignaciones · filtrado', () => {
    it('usa activo = true por defecto cuando no se especifica', async () => {
      repositorio.listar.mockResolvedValue([asignacion()]);

      const resultado = await servicio.listar();

      expect(repositorio.listar).toHaveBeenCalledWith({
        meseroId: undefined,
        activo: true,
      });
      expect(resultado).toHaveLength(1);
      expect(resultado[0].activo).toBe(true);
    });

    it('filtra por meseroId y por activo = false e incluye fechaHoraFin en ISO-8601', async () => {
      repositorio.listar.mockResolvedValue([
        asignacion({
          id: ASIGNACION_PREVIA_ID,
          mesaId: OTRA_MESA_ID,
          meseroId: MESERO_1,
          fechaHoraInicio: INICIO_PREVIO,
          fechaHoraFin: AHORA,
          activo: false,
        }),
      ]);

      const resultado = await servicio.listar({ meseroId: MESERO_1, activo: false });

      expect(repositorio.listar).toHaveBeenCalledWith({
        meseroId: MESERO_1,
        activo: false,
      });
      expect(resultado).toEqual([
        {
          asignacionId: ASIGNACION_PREVIA_ID,
          mesaId: OTRA_MESA_ID,
          meseroId: MESERO_1,
          fechaHoraInicio: INICIO_PREVIO.toISOString(),
          fechaHoraFin: AHORA.toISOString(),
          activo: false,
        },
      ]);
    });
  });
});
