import type { Socket } from 'socket.io';
import {
  firmarJwtHs256,
  JWT_ISSUER,
  normalizarBearerToken,
  verificarJwtHs256,
} from '../common/auth/jwt-hs256.util';

export { JWT_ISSUER };

export interface WsJwtPayload {
  sub: string;
  staffId?: string;
  userType?: string;
  roles?: string[];
  permissions: string[];
  iss?: string;
  iat?: number;
  exp?: number;
  nbf?: number;
  mustChangePassword?: boolean;
  [claim: string]: unknown;
}

/**
 * HALL-19 / SPEC §6.2: extrae el token JWT del handshake de Socket.io únicamente mediante:
 * 1. `handshake.auth.token` (contrato oficial)
 * 2. `handshake.headers.authorization` (cabecera HTTP estándar)
 * Se rechaza explícitamente `?token=` en query string para no exponer JWTs en logs de acceso.
 */
export function extraerTokenHandshake(
  client: Pick<Socket, 'handshake'> | undefined | null,
): string | null {
  const handshake = client?.handshake;
  if (!handshake) {
    return null;
  }

  const tokenAuth = normalizarBearerToken(handshake.auth?.token);
  if (tokenAuth) {
    return tokenAuth;
  }

  const headerAuth = handshake.headers?.authorization;
  const valorHeader = Array.isArray(headerAuth) ? headerAuth[0] : headerAuth;
  return normalizarBearerToken(valorHeader);
}

/**
 * Verifica la firma HS256, algoritmo, emisor (`urn:fmat:restaurant:auth`), vigencia (`exp` obligatorio, `nbf`),
 * formato UUID v4 en `sub` y ausencia de `mustChangePassword === true` reutilizando `jwt-hs256.util.ts`.
 */
export function verificarTokenJwtHs256(
  token: string | null | undefined,
  secret?: string,
): WsJwtPayload | null {
  const verificado = verificarJwtHs256(token, {
    secret,
    lanzarEnPasswordTemporal: false,
  });
  if (!verificado) {
    return null;
  }

  return {
    ...(verificado.payload as Record<string, unknown>),
    sub: verificado.sub,
    staffId: verificado.staffId,
    ...(verificado.userType ? { userType: verificado.userType } : {}),
    roles: verificado.roles.length > 0 ? verificado.roles : undefined,
    permissions: verificado.permissions,
    iss: verificado.iss,
    iat: verificado.iat,
    exp: verificado.exp,
    nbf: verificado.nbf,
    mustChangePassword: verificado.mustChangePassword,
  };
}

/**
 * Genera un token JWT firmado con HS256 (útil para pruebas de integración y desarrollo local).
 */
export function firmarTokenJwtHs256(payload: Record<string, unknown>, secret?: string): string {
  return firmarJwtHs256(payload, secret);
}
