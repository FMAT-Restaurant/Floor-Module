import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { WsException } from '@nestjs/websockets';
import {
  EstadoMesa,
  EVENT_TOPICS,
  type EsperaMesaDisponiblePayload,
  type MesaEstadoActualizadoPayload,
  type ReservaProximaAlertaPayload,
} from '@floor/shared';
import { createHmac } from 'node:crypto';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import type { Server, Socket as ServerSocket } from 'socket.io';
import type { OutboxRelayService } from '../events/outbox-relay.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  esSalaTematicaValida,
  extraerTokenHandshake,
  firmarTokenJwtHs256,
  GatewaysModule,
  resolverCorsOrigin,
  resolverSalasSolicitadas,
  SALA_WS_EVENTS,
  SALA_WS_NAMESPACE,
  SALA_WS_ROOMS,
  SalaWebSocketGateway,
  verificarTokenJwtHs256,
} from './index';

const TEST_WS_JWT_SECRET = 'secreto-pruebas-gateway-ws-2026';

function expFuturo(segundos = 3600): number {
  return Math.floor(Date.now() / 1000) + segundos;
}

describe('SalaWebSocketGateway y utilidades JWT (BE-005)', () => {
  const secretOriginal = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = TEST_WS_JWT_SECRET;
  });

  afterAll(() => {
    if (secretOriginal === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = secretOriginal;
    }
  });

  const TOKEN_SIMULADO = firmarTokenJwtHs256(
    {
      sub: '550e8400-e29b-41d4-a716-446655440001',
      staffId: 'M000104',
      roles: ['MESERO'],
      permissions: ['sala:tables:view'],
      iss: 'urn:fmat:restaurant:auth',
      exp: expFuturo(),
    },
    TEST_WS_JWT_SECRET,
  );

  describe('ws-jwt.util · Extracción y validación HS256 (SPEC §6.2, ADR-007)', () => {
    it('firma y verifica un token HS256 válido con roles e identidad', () => {
      const verificado = verificarTokenJwtHs256(`Bearer ${TOKEN_SIMULADO}`);

      expect(verificado).toMatchObject({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        staffId: 'M000104',
        roles: ['MESERO'],
      });
    });

    it('rechaza tokens vacíos, malformados, con algoritmo distinto, firma inválida, payload inválido, sin sub o expirados', () => {
      expect(verificarTokenJwtHs256(null)).toBeNull();
      expect(verificarTokenJwtHs256('   ')).toBeNull();
      expect(verificarTokenJwtHs256('Bearer   ')).toBeNull();
      expect(verificarTokenJwtHs256('solo.dos')).toBeNull();
      expect(verificarTokenJwtHs256('..')).toBeNull();

      // Header con algoritmo distinto de HS256
      const headerNone = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
      const payloadValido = Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64url');
      expect(verificarTokenJwtHs256(`${headerNone}.${payloadValido}.sig`)).toBeNull();

      // Header JSON inválido o no-objeto
      const headerInvalido = Buffer.from('no-json').toString('base64url');
      expect(verificarTokenJwtHs256(`${headerInvalido}.${payloadValido}.sig`)).toBeNull();
      const headerArray = Buffer.from('[]').toString('base64url');
      expect(verificarTokenJwtHs256(`${headerArray}.${payloadValido}.sig`)).toBeNull();

      // Payload con firma válida pero JSON no-objeto
      const headerHs256 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
        'base64url',
      );
      const payloadNoObj = Buffer.from('[]').toString('base64url');
      const sigNoObj = createHmac('sha256', TEST_WS_JWT_SECRET)
        .update(`${headerHs256}.${payloadNoObj}`)
        .digest('base64url');
      expect(
        verificarTokenJwtHs256(`${headerHs256}.${payloadNoObj}.${sigNoObj}`, TEST_WS_JWT_SECRET),
      ).toBeNull();

      // Firma con otro secreto
      const subValido = '550e8400-e29b-41d4-a716-446655440001';
      const otroSecreto = firmarTokenJwtHs256(
        { sub: subValido, iss: 'urn:fmat:restaurant:auth', exp: expFuturo() },
        'otro-secreto',
      );
      expect(verificarTokenJwtHs256(otroSecreto, TEST_WS_JWT_SECRET)).toBeNull();

      // Payload sin sub válido o sub que no es UUID v4
      const sinSub = firmarTokenJwtHs256({
        sub: '   ',
        iss: 'urn:fmat:restaurant:auth',
        exp: expFuturo(),
      });
      expect(verificarTokenJwtHs256(sinSub)).toBeNull();
      const subNoUuid = firmarTokenJwtHs256({
        sub: 'u1',
        iss: 'urn:fmat:restaurant:auth',
        exp: expFuturo(),
      });
      expect(verificarTokenJwtHs256(subNoUuid)).toBeNull();

      // Token sin exp es rechazado (HALL-12)
      const sinExp = firmarTokenJwtHs256({
        sub: subValido,
        iss: 'urn:fmat:restaurant:auth',
      });
      expect(verificarTokenJwtHs256(sinExp)).toBeNull();

      // Token con iss inválido o mustChangePassword: true (IMP-04)
      const issInvalido = firmarTokenJwtHs256({
        sub: subValido,
        iss: 'urn:otro:emisor',
        exp: expFuturo(),
      });
      expect(verificarTokenJwtHs256(issInvalido)).toBeNull();

      const passwordTemporal = firmarTokenJwtHs256({
        sub: subValido,
        iss: 'urn:fmat:restaurant:auth',
        exp: expFuturo(),
        mustChangePassword: true,
      });
      expect(verificarTokenJwtHs256(passwordTemporal)).toBeNull();

      // Token expirado o con nbf en el futuro
      const expirado = firmarTokenJwtHs256({
        sub: subValido,
        iss: 'urn:fmat:restaurant:auth',
        exp: Math.floor(Date.now() / 1000) - 60,
      });
      expect(verificarTokenJwtHs256(expirado)).toBeNull();

      const nbfFuturo = firmarTokenJwtHs256({
        sub: subValido,
        iss: 'urn:fmat:restaurant:auth',
        nbf: Math.floor(Date.now() / 1000) + 60,
        exp: expFuturo(),
      });
      expect(verificarTokenJwtHs256(nbfFuturo)).toBeNull();

      // Token con exp futuro válido
      const vigente = firmarTokenJwtHs256({
        sub: subValido,
        iss: 'urn:fmat:restaurant:auth',
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      expect(verificarTokenJwtHs256(vigente)?.sub).toBe(subValido);
    });

    it('HALL-19: extrae el token solo de auth.token y headers.authorization, ignorando query.token', () => {
      expect(extraerTokenHandshake(undefined)).toBeNull();
      expect(extraerTokenHandshake({ handshake: undefined } as unknown as ServerSocket)).toBeNull();

      const desdeAuth = extraerTokenHandshake({
        handshake: {
          auth: { token: 'Bearer tok-auth' },
          headers: { authorization: 'Bearer tok-header' },
          query: { token: 'tok-query' },
        },
      } as unknown as ServerSocket);
      expect(desdeAuth).toBe('tok-auth');

      const desdeHeaderArray = extraerTokenHandshake({
        handshake: {
          auth: {},
          headers: { authorization: ['Bearer tok-header-arr'] },
          query: {},
        },
      } as unknown as ServerSocket);
      expect(desdeHeaderArray).toBe('tok-header-arr');

      const soloQuery = extraerTokenHandshake({
        handshake: {
          auth: { token: 123 },
          headers: {},
          query: { token: 'tok-query-inseguro' },
        },
      } as unknown as ServerSocket);
      expect(soloQuery).toBeNull();
    });
  });

  describe('CORS y validación de salas temáticas', () => {
    it('resuelve CORS_ORIGIN con valores por defecto, un solo origen o múltiples orígenes', () => {
      const originalCors = process.env.CORS_ORIGIN;
      delete process.env.CORS_ORIGIN;
      try {
        const expectedDefaults = [
          'http://localhost:3000',
          'http://localhost:5173',
          'http://localhost:5174',
          'http://localhost:8000',
          'http://localhost:3001',
        ];
        expect(resolverCorsOrigin(undefined)).toEqual(expectedDefaults);
        expect(resolverCorsOrigin('   ')).toEqual(expectedDefaults);
        expect(resolverCorsOrigin(' , , ')).toEqual(expectedDefaults);
        expect(resolverCorsOrigin('https://pos.fmat.mx')).toBe('https://pos.fmat.mx');
        expect(resolverCorsOrigin('http://localhost:3000, https://pos.fmat.mx')).toEqual([
          'http://localhost:3000',
          'https://pos.fmat.mx',
        ]);
        expect(resolverCorsOrigin('*')).toBe(true);
        expect(resolverCorsOrigin('http://localhost:3000, *')).toBe(true);
      } finally {
        if (originalCors !== undefined) {
          process.env.CORS_ORIGIN = originalCors;
        }
      }
    });

    it('valida y normaliza los distintos formatos de payload para unirse a salas temáticas', () => {
      expect(esSalaTematicaValida('plano')).toBe(true);
      expect(esSalaTematicaValida('recepcion')).toBe(true);
      expect(esSalaTematicaValida('cocina')).toBe(false);

      expect(resolverSalasSolicitadas('plano')).toEqual(['plano']);
      expect(resolverSalasSolicitadas(['plano', 'recepcion', 'plano'])).toEqual([
        'plano',
        'recepcion',
      ]);
      expect(resolverSalasSolicitadas({ room: 'recepcion' })).toEqual(['recepcion']);
      expect(resolverSalasSolicitadas({ sala: 'plano' })).toEqual(['plano']);
      expect(resolverSalasSolicitadas({ rooms: ['plano', 'recepcion'] })).toEqual([
        'plano',
        'recepcion',
      ]);
      expect(resolverSalasSolicitadas({ salas: ['recepcion'] })).toEqual(['recepcion']);

      expect(() => resolverSalasSolicitadas(null)).toThrow(WsException);
      expect(() => resolverSalasSolicitadas({})).toThrow(WsException);
      expect(() => resolverSalasSolicitadas('invalida')).toThrow(WsException);
      expect(() => resolverSalasSolicitadas([123])).toThrow(WsException);
    });
  });

  describe('Comportamiento unitario de SalaWebSocketGateway y conexión con OutboxRelayService', () => {
    it('desconecta en handleConnection cuando el socket no presenta un token válido y acepta cuando es válido', () => {
      const gateway = new SalaWebSocketGateway();
      const disconnect = jest.fn();
      const socketInvalido = {
        id: 'sock-1',
        handshake: { auth: {}, headers: {}, query: {} },
        data: {},
        disconnect,
      } as unknown as ServerSocket;

      expect(gateway.handleConnection(socketInvalido)).toBe(false);
      expect(disconnect).toHaveBeenCalledWith(true);

      const socketValido = {
        id: 'sock-2',
        handshake: { auth: { token: `Bearer ${TOKEN_SIMULADO}` }, headers: {}, query: {} },
        data: null,
        disconnect: jest.fn(),
      } as unknown as ServerSocket;

      expect(gateway.handleConnection(socketValido)).toBe(true);
      expect((socketValido.data as any).user.sub).toBe('550e8400-e29b-41d4-a716-446655440001');
      gateway.handleDisconnect(socketValido);
    });

    it('rechaza handleJoinRoom si el socket no está autenticado', async () => {
      const gateway = new SalaWebSocketGateway();
      const disconnect = jest.fn();
      const socketSinAuth = {
        id: 'sock-no-auth',
        handshake: { auth: {}, headers: {}, query: {} },
        data: {},
        disconnect,
      } as unknown as ServerSocket;

      await expect(gateway.handleJoinRoom(socketSinAuth, 'plano')).rejects.toThrow(WsException);
      expect(disconnect).toHaveBeenCalledWith(true);
    });

    it('se suscribe a OutboxRelayService y difunde eventos de mesa, reserva y espera', async () => {
      type OutboxListenerFn = (evento: {
        routingKey: string;
        payload: unknown;
      }) => Promise<void> | void;
      const registerListenerMock = jest.fn<() => void, [OutboxListenerFn]>();
      const unsubscribeMock = jest.fn();
      registerListenerMock.mockReturnValue(unsubscribeMock);
      const relayMock = {
        registerListener: registerListenerMock,
      } as unknown as OutboxRelayService;

      const gateway = new SalaWebSocketGateway(relayMock);
      const emitRoomMock = jest.fn();
      const toMock = jest.fn().mockReturnValue({ emit: emitRoomMock });
      gateway.server = {
        to: toMock,
        emit: jest.fn(),
      } as unknown as Server;

      gateway.onModuleInit();
      expect(registerListenerMock).toHaveBeenCalledTimes(1);
      const listenerCapturado = registerListenerMock.mock.calls[0][0];

      const payloadMesa: MesaEstadoActualizadoPayload = {
        mesaId: 'mesa-1',
        estado: EstadoMesa.OCUPADA,
        unionId: null,
        timestamp: '2026-10-24T18:00:00.000Z',
      };
      await listenerCapturado?.({
        routingKey: EVENT_TOPICS.MESA_ESTADO_ACTUALIZADO,
        payload: payloadMesa,
      });

      expect(toMock).toHaveBeenCalledWith(SALA_WS_ROOMS.PLANO);
      expect(emitRoomMock).toHaveBeenCalledWith(
        SALA_WS_EVENTS.MESA_ESTADO_ACTUALIZADO,
        payloadMesa,
      );

      const payloadReserva: ReservaProximaAlertaPayload = {
        reservaId: 'res-1',
        mesaId: 'mesa-1',
        nombreContacto: 'Ana López',
        horaInicio: '2026-10-24T19:00:00.000Z',
        minutosRestantes: 15,
        timestamp: '2026-10-24T18:45:00.000Z',
      };
      await listenerCapturado?.({
        routingKey: EVENT_TOPICS.RESERVA_PROXIMA_ALERTA,
        payload: payloadReserva,
      });

      expect(toMock).toHaveBeenCalledWith(SALA_WS_ROOMS.RECEPCION);
      expect(emitRoomMock).toHaveBeenCalledWith(
        SALA_WS_EVENTS.RESERVA_PROXIMA_ALERTA,
        payloadReserva,
      );

      const payloadEspera: EsperaMesaDisponiblePayload = {
        mesaId: 'mesa-1',
        esperaId: 'esp-1',
        cliente: { nombre: 'Carlos Ruiz', cantidadPersonas: 2 },
      };
      gateway.emitirEsperaMesaDisponible(payloadEspera, [SALA_WS_ROOMS.RECEPCION]);
      expect(toMock).toHaveBeenCalledWith([SALA_WS_ROOMS.RECEPCION]);
      expect(emitRoomMock).toHaveBeenCalledWith(
        SALA_WS_EVENTS.ESPERA_MESA_DISPONIBLE,
        payloadEspera,
      );

      // Emite también con arrays en mesa y reserva
      gateway.emitirMesaEstadoActualizado(payloadMesa, [SALA_WS_ROOMS.PLANO]);
      gateway.emitirReservaProximaAlerta(payloadReserva, [SALA_WS_ROOMS.RECEPCION]);

      // Desempaqueta EventEnvelope accidental ({ eventId, eventType, payload }) antes de emitir por WS (BLOQ-04)
      emitRoomMock.mockClear();
      gateway.procesarEventoOutbox({
        routingKey: EVENT_TOPICS.MESA_ESTADO_ACTUALIZADO,
        payload: {
          eventId: 'e1000000-0000-4000-8000-000000000001',
          eventType: EVENT_TOPICS.MESA_ESTADO_ACTUALIZADO,
          payload: payloadMesa,
        } as any,
      });
      expect(emitRoomMock).toHaveBeenCalledWith(
        SALA_WS_EVENTS.MESA_ESTADO_ACTUALIZADO,
        payloadMesa,
      );

      // Ignora payloads nulos o cuando server no está definido
      gateway.procesarEventoOutbox({ routingKey: 'otro', payload: null as any });
      gateway.server = undefined as unknown as Server;
      gateway.emitirMesaEstadoActualizado(payloadMesa);
      gateway.emitirReservaProximaAlerta(payloadReserva);
      gateway.emitirEsperaMesaDisponible(payloadEspera);

      gateway.onModuleDestroy();
      expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('Integración Socket.io en tiempo real con socket.io-client en /sala', () => {
    let app: INestApplication;
    let gateway: SalaWebSocketGateway;
    let baseWsUrl: string;
    const clientesActivos: ClientSocket[] = [];

    function crearCliente(opciones: Parameters<typeof io>[1]): ClientSocket {
      const cliente = io(`${baseWsUrl}${SALA_WS_NAMESPACE}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        ...opciones,
      });
      clientesActivos.push(cliente);
      return cliente;
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [GatewaysModule],
      })
        .overrideProvider(PrismaService)
        .useValue({
          $connect: jest.fn(),
          $disconnect: jest.fn(),
        })
        .compile();

      app = moduleRef.createNestApplication();
      await app.listen(0);
      baseWsUrl = await app.getUrl();
      gateway = moduleRef.get(SalaWebSocketGateway);
    });

    afterEach(() => {
      while (clientesActivos.length > 0) {
        const cliente = clientesActivos.pop();
        cliente?.disconnect();
      }
    });

    afterAll(async () => {
      await app.close();
    });

    it('rechaza la conexión durante el handshake si no se envía token o si el token es inválido', async () => {
      const clienteSinToken = crearCliente({ auth: {} });

      const errorSinToken = await new Promise<Error>((resolve, reject) => {
        clienteSinToken.once('connect', () =>
          reject(new Error('No debía permitir conectarse sin token')),
        );
        clienteSinToken.once('connect_error', (err) => resolve(err));
      });
      expect(errorSinToken.message).toContain('UNAUTHORIZED');

      const clienteTokenInvalido = crearCliente({
        auth: { token: 'Bearer token.falso.invalido' },
      });

      const errorTokenInvalido = await new Promise<Error>((resolve, reject) => {
        clienteTokenInvalido.once('connect', () =>
          reject(new Error('No debía permitir conectarse con token inválido')),
        );
        clienteTokenInvalido.once('connect_error', (err) => resolve(err));
      });
      expect(errorTokenInvalido.message).toContain('UNAUTHORIZED');
    });

    it('HALL-05 / HALL-19: rechaza en handshake a ALMACENISTA sin permisos sala:* y a clientes con token solo en query string', async () => {
      const tokenAlmacenista = firmarTokenJwtHs256(
        {
          sub: '550e8400-e29b-41d4-a716-446655440099',
          roles: ['ALMACENISTA'],
          permissions: ['inventory:stock:view'],
          iss: 'urn:fmat:restaurant:auth',
          exp: expFuturo(),
        },
        TEST_WS_JWT_SECRET,
      );

      const clienteAlmacenista = crearCliente({
        auth: { token: `Bearer ${tokenAlmacenista}` },
      });
      const errAlmacenista = await new Promise<Error>((resolve, reject) => {
        clienteAlmacenista.once('connect', () =>
          reject(new Error('ALMACENISTA sin permisos sala:* no debía conectarse')),
        );
        clienteAlmacenista.once('connect_error', resolve);
      });
      expect(errAlmacenista.message).toContain('FORBIDDEN');

      const clienteQuery = crearCliente({
        query: { token: TOKEN_SIMULADO },
      });
      const errQuery = await new Promise<Error>((resolve, reject) => {
        clienteQuery.once('connect', () =>
          reject(new Error('El token por query string (?token=) debía ser rechazado')),
        );
        clienteQuery.once('connect_error', resolve);
      });
      expect(errQuery.message).toContain('UNAUTHORIZED');
    });

    it('HALL-05: exige joinRoom explícito con PBAC (sin fallback global) y bloquea acceso a recepcion sin permisos de reservas/espera', async () => {
      const tokenSoloPlano = firmarTokenJwtHs256(
        {
          sub: '550e8400-e29b-41d4-a716-446655440001',
          roles: ['MESERO'],
          permissions: ['sala:tables:view'],
          iss: 'urn:fmat:restaurant:auth',
          exp: expFuturo(),
        },
        TEST_WS_JWT_SECRET,
      );
      const tokenHostRecepcion = firmarTokenJwtHs256(
        {
          sub: '550e8400-e29b-41d4-a716-446655440002',
          roles: ['HOST'],
          permissions: ['sala:tables:view', 'sala:reservations:view', 'sala:waitlist_entries:view'],
          iss: 'urn:fmat:restaurant:auth',
          exp: expFuturo(),
        },
        TEST_WS_JWT_SECRET,
      );
      const tokenUserTypeAdmin = firmarTokenJwtHs256(
        {
          sub: '550e8400-e29b-41d4-a716-446655440003',
          userType: 'ADMIN',
          roles: [],
          permissions: [],
          iss: 'urn:fmat:restaurant:auth',
          exp: expFuturo(),
        },
        TEST_WS_JWT_SECRET,
      );

      const clientePlano = crearCliente({ auth: { token: `Bearer ${tokenSoloPlano}` } });
      const clienteRecepcion = crearCliente({ auth: { token: `Bearer ${tokenHostRecepcion}` } });
      const clienteAdmin = crearCliente({ auth: { token: `Bearer ${tokenUserTypeAdmin}` } });

      await Promise.all([
        new Promise<void>((resolve, reject) => {
          clientePlano.once('connect', () => resolve());
          clientePlano.once('connect_error', reject);
        }),
        new Promise<void>((resolve, reject) => {
          clienteRecepcion.once('connect', () => resolve());
          clienteRecepcion.once('connect_error', reject);
        }),
        new Promise<void>((resolve, reject) => {
          clienteAdmin.once('connect', () => resolve());
          clienteAdmin.once('connect_error', reject);
        }),
      ]);

      // Sin unirse a ninguna sala, nadie recibe eventos (no existe fallback global)
      let recibidoSinSala = false;
      clientePlano.on(SALA_WS_EVENTS.MESA_ESTADO_ACTUALIZADO, () => {
        recibidoSinSala = true;
      });
      gateway.emitirMesaEstadoActualizado({
        mesaId: '00000000-0000-4000-8000-000000000099',
        estado: EstadoMesa.LIBRE,
        unionId: null,
        timestamp: new Date('2026-10-24T12:00:00.000Z').toISOString(),
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(recibidoSinSala).toBe(false);

      // MESERO con solo sala:tables:view NO puede unirse a 'recepcion'
      const errorRecepcion = await new Promise<unknown>((resolve) => {
        clientePlano.once('exception', resolve);
        clientePlano.emit('joinRoom', { room: 'recepcion' });
      });
      expect(JSON.stringify(errorRecepcion)).toContain('FORBIDDEN');

      // MESERO sí puede unirse a 'plano'; HOST puede unirse a 'recepcion'; userType ADMIN a ambas
      const ackPlano = await clientePlano.emitWithAck('joinRoom', { room: 'plano' });
      expect(ackPlano).toEqual({ ok: true, room: 'plano', salas: ['plano'] });

      const ackRecepcion = await clienteRecepcion.emitWithAck('unirse_sala', 'recepcion');
      expect(ackRecepcion).toEqual({ ok: true, room: 'recepcion', salas: ['recepcion'] });

      const ackAdmin = await clienteAdmin.emitWithAck('joinRoom', ['plano', 'recepcion']);
      expect(ackAdmin).toEqual({ ok: true, room: 'plano', salas: ['plano', 'recepcion'] });

      let recibidoEnRecepcion = false;
      clienteRecepcion.on(SALA_WS_EVENTS.MESA_ESTADO_ACTUALIZADO, () => {
        recibidoEnRecepcion = true;
      });

      const payloadEsperado: MesaEstadoActualizadoPayload = {
        mesaId: '11111111-1111-4111-8111-111111111111',
        estado: EstadoMesa.LIMPIEZA_PENDIENTE,
        unionId: null,
        timestamp: new Date('2026-10-24T12:30:00.000Z').toISOString(),
      };

      const eventoRecibidoPromesa = new Promise<MesaEstadoActualizadoPayload>((resolve) => {
        clientePlano.once(SALA_WS_EVENTS.MESA_ESTADO_ACTUALIZADO, resolve);
      });

      gateway.emitirMesaEstadoActualizado(payloadEsperado);

      await expect(eventoRecibidoPromesa).resolves.toEqual(payloadEsperado);
      expect(recibidoEnRecepcion).toBe(false);
    });
  });
});
