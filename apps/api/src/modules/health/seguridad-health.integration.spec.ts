import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { EstadoMesa, type AsignacionDto, type MesaDto } from '@floor/shared';
import { AppModule } from '../../app.module';
import { configurarApp, PREFIJO_GLOBAL } from '../../app.setup';
import {
  firmarJwtHs256,
  HEADER_GATEWAY_SECRET,
  JWT_ISSUER,
} from '../../common/guards/identity.guard';
import { CORRELATION_ID_HEADER } from '../../common/interceptors/correlation.interceptor';
import { RabbitMqPublisher } from '../../events/rabbitmq.publisher';
import { PrismaService } from '../../prisma/prisma.service';
import { AsignacionesService } from '../mesas/asignaciones.service';
import { MesaEstadoService } from '../mesas/mesa-estado.service';
import { MesasService } from '../mesas/mesas.service';

const MESA_ID = 'a1000000-0000-4000-8000-000000000001';
const MESERO_ID = 'b1000000-0000-4000-8000-000000000001';
const ADMIN_ID = 'e1000000-0000-4000-8000-000000000001';
const TEST_JWT_SECRET = 'secreto-pruebas-integracion-seguridad-health-2026';
const TEST_GATEWAY_SECRET = 'secreto-gateway-integracion-health-2026';

function expFuturo(segundos = 3600): number {
  return Math.floor(Date.now() / 1000) + segundos;
}

function bearerHeader(claims: Record<string, unknown>): Record<string, string> {
  const token = firmarJwtHs256(
    {
      iss: JWT_ISSUER,
      exp: expFuturo(),
      ...claims,
    },
    TEST_JWT_SECRET,
  );
  return { Authorization: `Bearer ${token}` };
}

const MESA_MOCK: MesaDto = {
  mesaId: MESA_ID,
  numeroMesa: 1,
  capacidad: 4,
  zona: 'Principal',
  estadoFisico: EstadoMesa.LIBRE,
  unionId: null,
  activo: true,
};

const ASIGNACION_MOCK: AsignacionDto = {
  asignacionId: 'f1000000-0000-4000-8000-000000000001',
  mesaId: MESA_ID,
  meseroId: MESERO_ID,
  fechaHoraInicio: '2026-10-24T18:00:00.000Z',
  fechaHoraFin: null,
  activo: true,
};

describe('Integración HTTP BE-011 / HALL-01..04,12,16: IdentityGuard, PermissionsGuard, CorrelationInterceptor y /health', () => {
  let app: NestExpressApplication;
  let baseUrl: string;
  const secretOriginal = process.env.JWT_SECRET;
  const gatewaySecretOriginal = process.env.GATEWAY_SHARED_SECRET;

  const prismaMock = {
    $connect: jest.fn().mockResolvedValue(undefined),
    $disconnect: jest.fn().mockResolvedValue(undefined),
    $queryRaw: jest.fn().mockResolvedValue([{ 1: 1 }]),
  };

  const publisherMock = {
    onModuleInit: jest.fn().mockResolvedValue(undefined),
    onModuleDestroy: jest.fn().mockResolvedValue(undefined),
    isConnected: jest.fn().mockReturnValue(true),
  };

  const mesasServiceMock = {
    listar: jest.fn().mockResolvedValue([MESA_MOCK]),
    listarEnVivo: jest
      .fn()
      .mockResolvedValue([
        { ...MESA_MOCK, tieneReservaProxima: false, ocupadaDesde: null, meseroId: null },
      ]),
    listarMias: jest
      .fn()
      .mockResolvedValue([
        { ...MESA_MOCK, tieneReservaProxima: false, ocupadaDesde: null, meseroId: MESERO_ID },
      ]),
    obtener: jest.fn().mockResolvedValue(MESA_MOCK),
    crear: jest.fn().mockResolvedValue(MESA_MOCK),
    actualizar: jest.fn().mockResolvedValue(MESA_MOCK),
    darDeBaja: jest.fn().mockResolvedValue(undefined),
  };

  const mesaEstadoServiceMock = {
    actualizarEstado: jest.fn().mockResolvedValue({ mesaId: MESA_ID, estado: EstadoMesa.LIBRE }),
  };

  const asignacionesServiceMock = {
    asignar: jest.fn().mockResolvedValue(ASIGNACION_MOCK),
    listar: jest.fn().mockResolvedValue([ASIGNACION_MOCK]),
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    delete process.env.GATEWAY_SHARED_SECRET;

    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(RabbitMqPublisher)
      .useValue(publisherMock)
      .overrideProvider(MesasService)
      .useValue(mesasServiceMock)
      .overrideProvider(MesaEstadoService)
      .useValue(mesaEstadoServiceMock)
      .overrideProvider(AsignacionesService)
      .useValue(asignacionesServiceMock)
      .compile();

    app = modulo.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configurarApp(app);
    await app.listen(0);
    baseUrl = await app.getUrl();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    delete process.env.GATEWAY_SHARED_SECRET;
    prismaMock.$queryRaw.mockResolvedValue([{ 1: 1 }]);
    publisherMock.isConnected.mockReturnValue(true);
  });

  afterAll(async () => {
    await app.close();
    if (secretOriginal === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = secretOriginal;
    }
    if (gatewaySecretOriginal === undefined) {
      delete process.env.GATEWAY_SHARED_SECRET;
    } else {
      process.env.GATEWAY_SHARED_SECRET = gatewaySecretOriginal;
    }
  });

  describe('GET /health y /api/v1/floor/health (SPEC §5.7, INT-001, HALL-11)', () => {
    it('expone GET /health y GET /api/v1/floor/health sin requerir autenticación y reporta PostgreSQL y RabbitMQ up', async () => {
      const resDirecto = await fetch(`${baseUrl}/health`);
      const bodyDirecto = await resDirecto.json();

      expect(resDirecto.status).toBe(200);
      expect(bodyDirecto).toEqual({
        status: 'ok',
        db: 'up',
        broker: 'up',
      });
      expect(resDirecto.headers.get(CORRELATION_ID_HEADER)).toEqual(expect.any(String));

      const resPerimetral = await fetch(`${baseUrl}/api/v1/floor/health`);
      const bodyPerimetral = await resPerimetral.json();

      expect(resPerimetral.status).toBe(200);
      expect(bodyPerimetral).toEqual({
        status: 'ok',
        db: 'up',
        broker: 'up',
      });
    });

    it('reporta estado degraded con HTTP 503 cuando PostgreSQL o el canal AMQP fallan', async () => {
      prismaMock.$queryRaw.mockRejectedValueOnce(new Error('Postgres offline'));
      publisherMock.isConnected.mockReturnValueOnce(false);

      const res = await fetch(`${baseUrl}/health`);
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body).toEqual({
        status: 'degraded',
        db: 'down',
        broker: 'down',
      });
    });
  });

  describe('IdentityGuard, Anti-Spoofing y JWT HS256 (HALL-01, HALL-04, HALL-12)', () => {
    it('rechaza con 401 NO_AUTENTICADO si no hay token Bearer ni gateway confiable', async () => {
      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`);
      const body = await res.json();

      expect(res.status).toBe(401);
      expect(body).toMatchObject({
        statusCode: 401,
        code: 'NO_AUTENTICADO',
      });
      expect(res.headers.get(CORRELATION_ID_HEADER)).toEqual(expect.any(String));
    });

    it('bloquea con 401 spoofing de cabeceras X-User-Id + X-User-Permissions: * sin JWT (HALL-01 / SEC-06)', async () => {
      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: {
          'X-User-Id': ADMIN_ID,
          'X-User-Roles': 'ADMINISTRADOR',
          'X-User-Permissions': '*',
        },
      });

      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toMatchObject({
        statusCode: 401,
        code: 'NO_AUTENTICADO',
      });
    });

    it('bloquea con 403 escalada de privilegios con JWT MESERO + cabeceras X-User-* ADMIN falsificadas (HALL-01 / HALL-16)', async () => {
      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...bearerHeader({
            sub: MESERO_ID,
            roles: ['MESERO'],
            permissions: ['sala:tables:view'],
          }),
          'X-User-Id': ADMIN_ID,
          'X-User-Roles': 'ADMINISTRADOR',
          'X-User-Permissions': '*',
        },
        body: JSON.stringify({ numeroMesa: 99, capacidad: 4, zona: 'Terraza' }),
      });

      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toMatchObject({
        statusCode: 403,
        code: 'NO_AUTORIZADO',
      });
    });

    it('autentica con cabeceras de Kong solo cuando GATEWAY_SHARED_SECRET coincide con X-Gateway-Secret', async () => {
      process.env.GATEWAY_SHARED_SECRET = TEST_GATEWAY_SECRET;
      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: {
          [HEADER_GATEWAY_SECRET]: TEST_GATEWAY_SECRET,
          'X-User-Id': MESERO_ID,
          'X-Staff-Id': 'H000104',
          'X-User-Roles': 'HOST',
          'X-User-Permissions': 'sala:tables:view',
          'X-Password-Temporary': 'false',
        },
      });

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual([MESA_MOCK]);
    });

    it('rechaza con 403 PASSWORD_CHANGE_REQUIRED cuando X-Password-Temporary es true (gateway confiable) o JWT tiene mustChangePassword: true', async () => {
      process.env.GATEWAY_SHARED_SECRET = TEST_GATEWAY_SECRET;
      const resKong = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: {
          [HEADER_GATEWAY_SECRET]: TEST_GATEWAY_SECRET,
          'X-User-Id': MESERO_ID,
          'X-Staff-Id': 'M000104',
          'X-User-Roles': 'MESERO',
          'X-Password-Temporary': 'true',
        },
      });

      expect(resKong.status).toBe(403);
      await expect(resKong.json()).resolves.toMatchObject({
        statusCode: 403,
        code: 'PASSWORD_CHANGE_REQUIRED',
      });

      const resJwt = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: bearerHeader({
          sub: MESERO_ID,
          roles: ['MESERO'],
          mustChangePassword: true,
        }),
      });

      expect(resJwt.status).toBe(403);
      await expect(resJwt.json()).resolves.toMatchObject({
        statusCode: 403,
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
    });

    it('autentica usando JWT HS256 con iss urn:fmat:restaurant:auth y exp vigente', async () => {
      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/estado-en-vivo`, {
        headers: bearerHeader({
          sub: MESERO_ID,
          staffId: 'H000104',
          roles: ['HOST'],
          permissions: ['sala:tables:view'],
        }),
      });

      expect(res.status).toBe(200);
    });

    it('rechaza con 401 un JWT firmado sin claim exp (HALL-12)', async () => {
      const tokenPerpetuo = firmarJwtHs256(
        {
          sub: ADMIN_ID,
          roles: ['ADMINISTRADOR'],
          permissions: ['*'],
          iss: JWT_ISSUER,
        },
        TEST_JWT_SECRET,
      );

      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: { Authorization: `Bearer ${tokenPerpetuo}` },
      });

      expect(res.status).toBe(401);
    });

    it('rechaza con 401 cuando el JWT tiene un emisor distinto a urn:fmat:restaurant:auth', async () => {
      const token = firmarJwtHs256(
        {
          sub: MESERO_ID,
          roles: ['MESERO'],
          iss: 'urn:fmat:otro:servicio',
          exp: expFuturo(),
        },
        TEST_JWT_SECRET,
      );

      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      expect(res.status).toBe(401);
    });
  });

  describe('PermissionsGuard y Catálogo PBAC estricto', () => {
    it('rechaza con 403 NO_AUTORIZADO cuando un usuario sin permisos de sala (ej. MESERO) intenta acceder o mutar mesas', async () => {
      const headersMesero = {
        'content-type': 'application/json',
        ...bearerHeader({
          sub: MESERO_ID,
          roles: ['MESERO'],
          permissions: ['orders:orders:view', 'orders:orders:create'],
        }),
      };

      const resGet = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: headersMesero,
      });
      const resPost = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        method: 'POST',
        headers: headersMesero,
        body: JSON.stringify({ numeroMesa: 10, capacidad: 4, zona: 'Terraza' }),
      });
      const resPatch = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}`, {
        method: 'PATCH',
        headers: headersMesero,
        body: JSON.stringify({ capacidad: 6 }),
      });
      const resDelete = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}`, {
        method: 'DELETE',
        headers: headersMesero,
      });

      expect(resGet.status).toBe(403);
      expect(resPost.status).toBe(403);
      expect(await resPost.json()).toMatchObject({
        statusCode: 403,
        code: 'NO_AUTORIZADO',
      });
      expect(resPatch.status).toBe(403);
      expect(resDelete.status).toBe(403);
    });

    it('permite a ADMINISTRADOR ejecutar el CRUD de mesas (POST, PATCH, DELETE) mediante bypass total', async () => {
      const headersAdmin = {
        'content-type': 'application/json',
        ...bearerHeader({
          sub: ADMIN_ID,
          staffId: 'ADMIN',
          roles: ['ADMINISTRADOR'],
          permissions: ['*'],
        }),
      };

      const resPost = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        method: 'POST',
        headers: headersAdmin,
        body: JSON.stringify({ numeroMesa: 10, capacidad: 4, zona: 'Terraza' }),
      });
      const resPatch = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}`, {
        method: 'PATCH',
        headers: headersAdmin,
        body: JSON.stringify({ capacidad: 6 }),
      });
      const resDelete = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}`, {
        method: 'DELETE',
        headers: headersAdmin,
      });

      expect(resPost.status).toBe(201);
      expect(resPatch.status).toBe(200);
      expect(resDelete.status).toBe(204);
    });

    it('permite bypass administrativo cuando el JWT declara userType: ADMIN aunque roles y permissions estén vacíos (HALL-04)', async () => {
      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...bearerHeader({
            sub: ADMIN_ID,
            userType: 'ADMIN',
            roles: [],
            permissions: [],
          }),
        },
        body: JSON.stringify({ numeroMesa: 15, capacidad: 4, zona: 'VIP' }),
      });

      expect(res.status).toBe(201);
    });

    it('permite bypass por wildcard * aunque el rol no sea ADMINISTRADOR', async () => {
      const resWildcard = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...bearerHeader({
            sub: ADMIN_ID,
            roles: ['HOST'],
            permissions: ['*'],
          }),
        },
        body: JSON.stringify({ numeroMesa: 12, capacidad: 4, zona: 'Interior' }),
      });

      expect(resWildcard.status).toBe(201);
    });

    it('autoriza PUT /mesas/:mesaId/mesero solo si posee sala:tables:assign_waiter', async () => {
      const body = JSON.stringify({ meseroId: MESERO_ID });

      const resSinPermiso = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}/mesero`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...bearerHeader({
            sub: MESERO_ID,
            roles: ['MESERO'],
            permissions: ['sala:tables:view'],
          }),
        },
        body,
      });
      const resConPermiso = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}/mesero`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...bearerHeader({
            sub: ADMIN_ID,
            roles: ['HOST'],
            permissions: ['sala:tables:assign_waiter'],
          }),
        },
        body,
      });

      expect(resSinPermiso.status).toBe(403);
      expect(resConPermiso.status).toBe(200);
    });

    it('autoriza consulta de mesa, cambio de estado y listado de asignaciones con los permisos PBAC exactos', async () => {
      const headersHost = {
        'content-type': 'application/json',
        ...bearerHeader({
          sub: MESERO_ID,
          roles: ['HOST'],
          permissions: ['sala:tables:view', 'sala:tables:update_status', 'sala:assignments:view'],
        }),
      };

      const resDetalle = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}`, {
        headers: headersHost,
      });
      const resEstado = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/${MESA_ID}/estado`, {
        method: 'PATCH',
        headers: headersHost,
        body: JSON.stringify({ estado: 'Libre' }),
      });
      const resAsignaciones = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/asignaciones`, {
        headers: headersHost,
      });

      expect(resDetalle.status).toBe(200);
      expect(resEstado.status).toBe(200);
      expect(resAsignaciones.status).toBe(200);
    });

    it('GET /mesas/mias exige sala:tables:view y propaga la identidad autenticada sin confundir con :mesaId', async () => {
      const resSinPermiso = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/mias`, {
        headers: bearerHeader({
          sub: MESERO_ID,
          roles: ['MESERO'],
          permissions: ['orders:orders:view'],
        }),
      });
      expect(resSinPermiso.status).toBe(403);

      const resConPermiso = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas/mias`, {
        headers: bearerHeader({
          sub: MESERO_ID,
          roles: ['MESERO'],
          permissions: ['sala:tables:view'],
        }),
      });
      expect(resConPermiso.status).toBe(200);
      expect(mesasServiceMock.listarMias).toHaveBeenCalledWith(MESERO_ID);
    });
  });

  describe('CorrelationInterceptor y Trazabilidad JSON', () => {
    it('propaga x-correlation-id enviado por el cliente en cabeceras de respuesta y logs JSON', async () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const correlationId = 'corr-id-personalizado-999';

      const res = await fetch(`${baseUrl}/${PREFIJO_GLOBAL}/mesas`, {
        headers: {
          ...bearerHeader({
            sub: ADMIN_ID,
            roles: ['ADMINISTRADOR'],
            permissions: ['*'],
          }),
          [CORRELATION_ID_HEADER]: correlationId,
        },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get(CORRELATION_ID_HEADER)).toBe(correlationId);

      const logsJson = logSpy.mock.calls
        .map((call) => call[0])
        .filter((msg): msg is string => typeof msg === 'string' && msg.includes(correlationId));
      expect(logsJson.length).toBeGreaterThanOrEqual(1);
      expect(JSON.parse(logsJson[0])).toMatchObject({
        correlationId,
        method: 'GET',
        userId: ADMIN_ID,
      });

      logSpy.mockRestore();
    });
  });
});
