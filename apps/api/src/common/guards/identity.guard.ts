import { createHash, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, HttpStatus, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY, type AuthenticatedUser } from '../auth/auth.decorators';
import {
  esAdminIdentidad,
  esUuidV4Valido,
  extraerRolesValidos,
  firmarJwtHs256,
  JWT_ISSUER,
  lanzarErrorPasswordTemporal,
  parsearListaSeparadaPorComas,
  verificarJwtHs256,
} from '../auth/jwt-hs256.util';
import { CODIGO_ERROR } from '../errors/codigos-error';
import { DomainException } from '../errors/domain.exception';

export { firmarJwtHs256, JWT_ISSUER, verificarJwtHs256 };

export const HEADER_USER_ID = 'x-user-id';
export const HEADER_STAFF_ID = 'x-staff-id';
export const HEADER_USER_TYPE = 'x-user-type';
export const HEADER_USER_ROLES = 'x-user-roles';
export const HEADER_USER_PERMISSIONS = 'x-user-permissions';
export const HEADER_PASSWORD_TEMPORARY = 'x-password-temporary';
export const HEADER_GATEWAY_SECRET = 'x-gateway-secret';

export interface RequestConIdentidad extends Request {
  user?: AuthenticatedUser;
  correlationId?: string;
}

function leerCabecera(headers: Record<string, unknown>, nombre: string): string | undefined {
  const valor = headers[nombre] ?? headers[nombre.toLowerCase()];
  if (Array.isArray(valor)) {
    const primero = valor[0];
    return typeof primero === 'string' ? primero.trim() : undefined;
  }
  return typeof valor === 'string' ? valor.trim() : undefined;
}

function coincideSecretoConstante(recibido: string, esperado: string): boolean {
  const digestRecibido = createHash('sha256').update(recibido).digest();
  const digestEsperado = createHash('sha256').update(esperado).digest();
  return timingSafeEqual(digestRecibido, digestEsperado);
}

/**
 * HALL-01: las cabeceras `X-User-*` solo son confiables si existe `GATEWAY_SHARED_SECRET`
 * configurado en el entorno y coincide exactamente con `X-Gateway-Secret`.
 */
function esGatewayConfiable(headers: Record<string, unknown>): boolean {
  const secretoEsperado = process.env.GATEWAY_SHARED_SECRET?.trim();
  if (!secretoEsperado) {
    return false;
  }
  const secretoRecibido = leerCabecera(headers, HEADER_GATEWAY_SECRET);
  if (!secretoRecibido) {
    return false;
  }
  return coincideSecretoConstante(secretoRecibido, secretoEsperado);
}

function tieneAccesoMinimo(identidad: {
  userType?: string;
  roles: readonly string[];
  permissions: readonly string[];
}): boolean {
  return (
    identidad.roles.length > 0 || identidad.permissions.length > 0 || esAdminIdentidad(identidad)
  );
}

/**
 * BE-011 / HALL-01 / HALL-04 / HALL-12 · Guard de autenticación con defensa en profundidad:
 * - Valida siempre `Authorization: Bearer <jwt>` HS256 (firma, `iss`, `exp` obligatorio, `sub` UUID v4).
 * - Solo acepta cabeceras perimetrales `X-User-*` cuando el gateway se autentica con
 *   `X-Gateway-Secret` coincidente con `GATEWAY_SHARED_SECRET`; en caso contrario las ignora.
 * - Rechaza `X-Password-Temporary: true` (cuando proviene de gateway confiable) o
 *   `mustChangePassword === true` en JWT con HTTP 403 `PASSWORD_CHANGE_REQUIRED`.
 * - Propaga `userType` (incluyendo bypass administrativo `userType === 'ADMIN'`) a `request.user`.
 */
@Injectable()
export class IdentityGuard implements CanActivate {
  private readonly reflector: Reflector;

  constructor(@Optional() reflector?: Reflector) {
    this.reflector = reflector ?? new Reflector();
  }

  canActivate(context: ExecutionContext): boolean {
    if (this.esRutaPublica(context)) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestConIdentidad>();
    const headers = (request?.headers ?? {}) as Record<string, unknown>;
    const gatewayVerificado = esGatewayConfiable(headers);

    if (gatewayVerificado) {
      const passwordTemporary = leerCabecera(headers, HEADER_PASSWORD_TEMPORARY);
      if (passwordTemporary?.trim().toLowerCase() === 'true') {
        lanzarErrorPasswordTemporal();
      }
    }

    const tieneHeaderAuth = leerCabecera(headers, 'authorization') !== undefined;
    if (tieneHeaderAuth) {
      const identidadJwt = this.extraerIdentidadDesdeJwt(headers);
      if (identidadJwt !== null) {
        request.user = identidadJwt;
        return true;
      }
      if (!gatewayVerificado) {
        throw this.noAutenticado();
      }
    }

    if (gatewayVerificado) {
      const identidadKong = this.extraerIdentidadDesdeKong(headers);
      if (identidadKong !== null) {
        request.user = identidadKong;
        return true;
      }
    }

    throw this.noAutenticado();
  }

  private noAutenticado(): DomainException {
    return new DomainException(
      HttpStatus.UNAUTHORIZED,
      CODIGO_ERROR.NO_AUTENTICADO,
      'Credenciales de identidad faltantes o inválidas',
    );
  }

  private esRutaPublica(context: ExecutionContext): boolean {
    const esPublico = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    return Boolean(esPublico);
  }

  private extraerIdentidadDesdeKong(headers: Record<string, unknown>): AuthenticatedUser | null {
    const rawUserId = leerCabecera(headers, HEADER_USER_ID);
    const rawRoles = leerCabecera(headers, HEADER_USER_ROLES);
    const rawPermissions = leerCabecera(headers, HEADER_USER_PERMISSIONS);
    const rawUserType = leerCabecera(headers, HEADER_USER_TYPE);

    if (!esUuidV4Valido(rawUserId)) {
      return null;
    }

    const roles = extraerRolesValidos(rawRoles);
    const permissions = parsearListaSeparadaPorComas(rawPermissions);
    const userType = rawUserType && rawUserType.length > 0 ? rawUserType.toUpperCase() : undefined;

    if (!tieneAccesoMinimo({ userType, roles, permissions })) {
      return null;
    }

    const rawStaffId = leerCabecera(headers, HEADER_STAFF_ID);

    return {
      userId: rawUserId.trim(),
      staffId: rawStaffId && rawStaffId.length > 0 ? rawStaffId : undefined,
      ...(userType ? { userType } : {}),
      roles,
      permissions,
    };
  }

  private extraerIdentidadDesdeJwt(headers: Record<string, unknown>): AuthenticatedUser | null {
    const authHeader = leerCabecera(headers, 'authorization');
    if (!authHeader) {
      return null;
    }

    const coincidencia = /^Bearer\s+(\S+)$/i.exec(authHeader);
    if (!coincidencia) {
      return null;
    }

    const verificado = verificarJwtHs256(coincidencia[1], {
      lanzarEnPasswordTemporal: true,
    });
    if (!verificado || !tieneAccesoMinimo(verificado)) {
      return null;
    }

    return {
      userId: verificado.userId,
      staffId: verificado.staffId,
      ...(verificado.userType ? { userType: verificado.userType } : {}),
      roles: verificado.roles,
      permissions: verificado.permissions,
    };
  }
}
