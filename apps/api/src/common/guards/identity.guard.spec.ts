import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { exigirJwtSecretConfigurado, verificarJwtHs256 } from '../auth/jwt-hs256.util';
import { CODIGO_ERROR } from '../errors/codigos-error';
import { DomainException } from '../errors/domain.exception';
import {
  firmarJwtHs256,
  HEADER_GATEWAY_SECRET,
  IdentityGuard,
  JWT_ISSUER,
  type RequestConIdentidad,
} from './identity.guard';

const USER_ID = 'e1000000-0000-4000-8000-000000000001';
const TEST_JWT_SECRET = 'secreto-pruebas-unitarias-identity-guard-2026';
const TEST_GATEWAY_SECRET = 'secreto-gateway-kong-sala-test-2026';

function expFuturo(segundos = 3600): number {
  return Math.floor(Date.now() / 1000) + segundos;
}

function crearContexto(headers: Record<string, unknown> = {}): {
  context: ExecutionContext;
  request: RequestConIdentidad;
} {
  const request = { headers } as unknown as RequestConIdentidad;
  const context = {
    getHandler: () => () => undefined,
    getClass: () => class DummyController {},
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { context, request };
}

describe('IdentityGuard (BE-011, HALL-01, HALL-03, HALL-04, HALL-12)', () => {
  const secretOriginal = process.env.JWT_SECRET;
  const gatewaySecretOriginal = process.env.GATEWAY_SHARED_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    delete process.env.GATEWAY_SHARED_SECRET;
  });

  afterEach(() => {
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
    jest.restoreAllMocks();
  });

  describe('rutas públicas (@Public)', () => {
    it('permite el paso sin validar cabeceras ni token si el endpoint es público', () => {
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValue(true),
      } as unknown as Reflector;
      const guard = new IdentityGuard(reflector);
      const { context } = crearContexto({});

      expect(guard.canActivate(context)).toBe(true);
    });
  });

  describe('anti-spoofing de cabeceras X-User-* (HALL-01)', () => {
    it('rechaza con 401 NO_AUTENTICADO cabeceras X-User-* sin JWT cuando no hay GATEWAY_SHARED_SECRET verificado', () => {
      const guard = new IdentityGuard();
      const { context } = crearContexto({
        'x-user-id': USER_ID,
        'x-staff-id': 'ADM000001',
        'x-user-roles': 'ADMINISTRADOR',
        'x-user-permissions': '*',
      });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
      try {
        guard.canActivate(context);
      } catch (error) {
        const domainError = error as DomainException;
        expect(domainError.getStatus()).toBe(401);
        expect(domainError.getResponse()).toMatchObject({
          statusCode: 401,
          code: CODIGO_ERROR.NO_AUTENTICADO,
        });
      }
    });

    it('ignora cabeceras X-User-* falsificadas de ADMIN cuando viene un JWT válido de MESERO (sin escalada de privilegios)', () => {
      const guard = new IdentityGuard();
      const tokenMesero = firmarJwtHs256({
        sub: USER_ID,
        staffId: 'M000104',
        roles: ['MESERO'],
        permissions: ['sala:tables:view'],
        iss: JWT_ISSUER,
        exp: expFuturo(),
      });
      const { context, request } = crearContexto({
        authorization: `Bearer ${tokenMesero}`,
        'x-user-id': 'f9000000-0000-4000-8000-000000000099',
        'x-user-roles': 'ADMINISTRADOR',
        'x-user-permissions': '*',
        'x-user-type': 'ADMIN',
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(request.user).toEqual({
        userId: USER_ID,
        staffId: 'M000104',
        roles: ['MESERO'],
        permissions: ['sala:tables:view'],
      });
    });

    it('rechaza con 401 si X-Gateway-Secret no coincide con GATEWAY_SHARED_SECRET', () => {
      process.env.GATEWAY_SHARED_SECRET = TEST_GATEWAY_SECRET;
      const guard = new IdentityGuard();
      const { context } = crearContexto({
        [HEADER_GATEWAY_SECRET]: 'secreto-equivocado',
        'x-user-id': USER_ID,
        'x-user-roles': 'ADMINISTRADOR',
        'x-user-permissions': '*',
      });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });
  });

  describe('autenticación mediante cabeceras de Kong con secreto compartido verificado', () => {
    beforeEach(() => {
      process.env.GATEWAY_SHARED_SECRET = TEST_GATEWAY_SECRET;
    });

    it('extrae X-User-Id, X-Staff-Id, X-User-Type, X-User-Roles y X-User-Permissions cuando X-Gateway-Secret es válido', () => {
      const guard = new IdentityGuard();
      const { context, request } = crearContexto({
        [HEADER_GATEWAY_SECRET]: TEST_GATEWAY_SECRET,
        'x-user-id': USER_ID,
        'x-staff-id': 'M000104',
        'x-user-type': 'staff',
        'x-user-roles': 'HOST, MESERO',
        'x-user-permissions': 'sala:tables:view, sala:tables:occupy',
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(request.user).toEqual({
        userId: USER_ID,
        staffId: 'M000104',
        userType: 'STAFF',
        roles: ['HOST', 'MESERO'],
        permissions: ['sala:tables:view', 'sala:tables:occupy'],
      });
    });

    it('acepta X-User-Type: ADMIN desde gateway confiable aun sin roles ni permisos explícitos (HALL-04)', () => {
      const guard = new IdentityGuard();
      const { context, request } = crearContexto({
        [HEADER_GATEWAY_SECRET]: TEST_GATEWAY_SECRET,
        'x-user-id': [USER_ID],
        'x-user-type': 'ADMIN',
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(request.user).toEqual({
        userId: USER_ID,
        staffId: undefined,
        userType: 'ADMIN',
        roles: [],
        permissions: [],
      });
    });

    it('rechaza con 403 PASSWORD_CHANGE_REQUIRED cuando X-Password-Temporary es true desde gateway confiable', () => {
      const guard = new IdentityGuard();
      const { context } = crearContexto({
        [HEADER_GATEWAY_SECRET]: TEST_GATEWAY_SECRET,
        'x-user-id': USER_ID,
        'x-user-roles': 'MESERO',
        'x-password-temporary': ' true ',
      });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
      try {
        guard.canActivate(context);
      } catch (error) {
        const domainError = error as DomainException;
        expect(domainError.getStatus()).toBe(403);
        expect(domainError.getResponse()).toMatchObject({
          statusCode: 403,
          code: CODIGO_ERROR.PASSWORD_CHANGE_REQUIRED,
        });
      }
    });

    it.each([
      ['falta X-User-Id', { 'x-user-roles': 'MESERO' }],
      ['X-User-Id vacío', { 'x-user-id': '   ', 'x-user-roles': 'MESERO' }],
      ['X-User-Id no es UUID v4', { 'x-user-id': 'no-es-uuid', 'x-user-roles': 'MESERO' }],
      [
        'X-User-Id es UUID v1 (no v4)',
        { 'x-user-id': '11111111-1111-1111-8111-111111111111', 'x-user-roles': 'MESERO' },
      ],
      ['falta X-User-Roles y permisos', { 'x-user-id': USER_ID }],
      ['X-User-Roles sin roles válidos', { 'x-user-id': USER_ID, 'x-user-roles': ' , ' }],
      [
        'X-User-Roles con roles fuera del enum canónico y sin permisos',
        { 'x-user-id': USER_ID, 'x-user-roles': 'INVITADO, DESCONOCIDO' },
      ],
    ])('rechaza con 401 NO_AUTENTICADO cuando %s y no hay JWT', (_caso, headers) => {
      const guard = new IdentityGuard();
      const { context } = crearContexto({
        [HEADER_GATEWAY_SECRET]: TEST_GATEWAY_SECRET,
        ...headers,
      });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });
  });

  describe('autenticación con token Bearer JWT (HS256)', () => {
    it('valida un JWT HS256 con iss, exp y extrae claims incluyendo userType', () => {
      const guard = new IdentityGuard();
      const ahora = Math.floor(Date.now() / 1000);
      const token = firmarJwtHs256({
        sub: USER_ID,
        staffId: 'ADMIN',
        userType: 'ADMIN',
        roles: ['ADMINISTRADOR', 'ROL_CAPITAN'],
        permissions: ['sala:tables:view'],
        iss: JWT_ISSUER,
        nbf: ahora - 10,
        exp: ahora + 3600,
      });
      const { context, request } = crearContexto({
        authorization: `Bearer ${token}`,
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(request.user).toEqual({
        userId: USER_ID,
        staffId: 'ADMIN',
        userType: 'ADMIN',
        roles: ['ADMINISTRADOR', 'ROL_CAPITAN'],
        permissions: ['sala:tables:view'],
      });
    });

    it('permite JWT con userType ADMIN aunque roles y permissions vengan vacíos (HALL-04)', () => {
      const guard = new IdentityGuard();
      const token = firmarJwtHs256({
        sub: USER_ID,
        userType: 'ADMIN',
        roles: [],
        permissions: [],
        iss: JWT_ISSUER,
        exp: expFuturo(),
      });
      const { context, request } = crearContexto({
        authorization: `Bearer ${token}`,
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(request.user).toEqual({
        userId: USER_ID,
        staffId: undefined,
        userType: 'ADMIN',
        roles: [],
        permissions: [],
      });
    });

    it('soporta claims userId, role y permissions como cadenas separadas por comas y JWT_SECRET personalizado', () => {
      process.env.JWT_SECRET = 'mi-secreto-personalizado-2026';
      const guard = new IdentityGuard();
      const token = firmarJwtHs256(
        {
          userId: USER_ID,
          role: 'HOST, MESERO',
          permissions: 'sala:reservations:view, sala:reservations:create',
          iss: JWT_ISSUER,
          exp: expFuturo(),
        },
        'mi-secreto-personalizado-2026',
      );
      const { context, request } = crearContexto({
        authorization: `Bearer ${token}`,
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(request.user).toEqual({
        userId: USER_ID,
        staffId: undefined,
        roles: ['HOST', 'MESERO'],
        permissions: ['sala:reservations:view', 'sala:reservations:create'],
      });
    });

    it('falla de forma controlada (fail-fast / fail-closed) si JWT_SECRET no está definido (HALL-03)', () => {
      const tokenValido = firmarJwtHs256(
        {
          sub: USER_ID,
          roles: ['ADMINISTRADOR'],
          permissions: ['*'],
          iss: JWT_ISSUER,
          exp: expFuturo(),
        },
        TEST_JWT_SECRET,
      );

      delete process.env.JWT_SECRET;

      expect(() => exigirJwtSecretConfigurado()).toThrow(/JWT_SECRET/);
      expect(() => firmarJwtHs256({ sub: USER_ID, iss: JWT_ISSUER, exp: expFuturo() })).toThrow(
        /JWT_SECRET/,
      );
      expect(verificarJwtHs256(tokenValido)).toBeNull();

      const guard = new IdentityGuard();
      const { context } = crearContexto({ authorization: `Bearer ${tokenValido}` });
      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });

    it('rechaza con 401 un JWT firmado válidamente que omite el claim exp (HALL-12)', () => {
      const guard = new IdentityGuard();
      const tokenSinExp = firmarJwtHs256({
        sub: USER_ID,
        roles: ['ADMINISTRADOR'],
        permissions: ['*'],
        iss: JWT_ISSUER,
      });
      const { context } = crearContexto({ authorization: `Bearer ${tokenSinExp}` });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });

    it('rechaza con 403 PASSWORD_CHANGE_REQUIRED si el JWT contiene mustChangePassword: true', () => {
      const guard = new IdentityGuard();
      const token = firmarJwtHs256({
        sub: USER_ID,
        roles: ['MESERO'],
        iss: JWT_ISSUER,
        exp: expFuturo(),
        mustChangePassword: true,
      });
      const { context } = crearContexto({ authorization: `Bearer ${token}` });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
      try {
        guard.canActivate(context);
      } catch (error) {
        const domainError = error as DomainException;
        expect(domainError.getStatus()).toBe(403);
        expect(domainError.getResponse()).toMatchObject({
          statusCode: 403,
          code: CODIGO_ERROR.PASSWORD_CHANGE_REQUIRED,
        });
      }
    });

    it('rechaza con 401 si el claim iss no es estrictamente urn:fmat:restaurant:auth', () => {
      const guard = new IdentityGuard();
      const token = firmarJwtHs256({
        sub: USER_ID,
        roles: ['MESERO'],
        iss: 'urn:otro:emisor',
        exp: expFuturo(),
      });
      const { context } = crearContexto({ authorization: `Bearer ${token}` });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });

    it('rechaza con 401 si la firma HS256 fue generada con otro secreto', () => {
      const guard = new IdentityGuard();
      const token = firmarJwtHs256(
        {
          sub: USER_ID,
          roles: ['MESERO'],
          iss: JWT_ISSUER,
          exp: expFuturo(),
        },
        'secreto-incorrecto',
      );
      const { context } = crearContexto({ authorization: `Bearer ${token}` });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });

    it('rechaza con 401 si el algoritmo en el header no es HS256', () => {
      const guard = new IdentityGuard();
      const token = firmarJwtHs256(
        { sub: USER_ID, roles: ['MESERO'], iss: JWT_ISSUER, exp: expFuturo() },
        TEST_JWT_SECRET,
        { alg: 'none', typ: 'JWT' },
      );
      const { context } = crearContexto({ authorization: `Bearer ${token}` });

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });

    it('rechaza con 401 si el token ha expirado (exp) o aún no es válido (nbf)', () => {
      const guard = new IdentityGuard();
      const ahora = Math.floor(Date.now() / 1000);
      const expirado = firmarJwtHs256({
        sub: USER_ID,
        roles: ['MESERO'],
        iss: JWT_ISSUER,
        exp: ahora - 60,
      });
      const futuro = firmarJwtHs256({
        sub: USER_ID,
        roles: ['MESERO'],
        iss: JWT_ISSUER,
        nbf: ahora + 60,
        exp: ahora + 3600,
      });

      expect(() =>
        guard.canActivate(crearContexto({ authorization: `Bearer ${expirado}` }).context),
      ).toThrow(DomainException);
      expect(() =>
        guard.canActivate(crearContexto({ authorization: `Bearer ${futuro}` }).context),
      ).toThrow(DomainException);
    });

    it.each([
      ['sin cabecera Authorization', {}],
      ['esquema distinto de Bearer', { authorization: 'Basic dXNlcjpwYXNz' }],
      ['token con menos de 3 partes', { authorization: 'Bearer a.b' }],
      ['header base64 corrupto', { authorization: 'Bearer !!!.eyJpc3MiOiJ1cm4ifQ.sig' }],
      [
        'firma con caracteres inválidos',
        {
          authorization: `Bearer ${firmarJwtHs256(
            { sub: USER_ID, iss: JWT_ISSUER, exp: expFuturo() },
            TEST_JWT_SECRET,
          )
            .split('.')
            .slice(0, 2)
            .join('.')}.firma$invalida`,
        },
      ],
      [
        'firma de longitud distinta',
        {
          authorization: `Bearer ${firmarJwtHs256(
            { sub: USER_ID, iss: JWT_ISSUER, exp: expFuturo() },
            TEST_JWT_SECRET,
          )
            .split('.')
            .slice(0, 2)
            .join('.')}.abc`,
        },
      ],
      [
        'payload sin sub ni userId',
        {
          authorization: `Bearer ${firmarJwtHs256(
            { roles: ['MESERO'], iss: JWT_ISSUER, exp: expFuturo() },
            TEST_JWT_SECRET,
          )}`,
        },
      ],
    ])('rechaza con 401 cuando el token es inválido (%s)', (_caso, headers) => {
      const guard = new IdentityGuard();
      const { context } = crearContexto(headers);

      expect(() => guard.canActivate(context)).toThrow(DomainException);
    });
  });
});
