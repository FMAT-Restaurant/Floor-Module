import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { gatewayAuthHeadersSchema, roleSchema } from '@floor/shared';
import { CODIGO_ERROR } from '../errors/codigos-error';
import { DomainException } from '../errors/domain.exception';

export const JWT_ISSUER = 'urn:fmat:restaurant:auth';

export const PATRON_UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface JwtHeader {
  alg?: unknown;
  typ?: unknown;
}

export interface JwtPayload {
  sub?: unknown;
  userId?: unknown;
  staffId?: unknown;
  userType?: unknown;
  roles?: unknown;
  role?: unknown;
  permissions?: unknown;
  iss?: unknown;
  exp?: unknown;
  nbf?: unknown;
  iat?: unknown;
  mustChangePassword?: unknown;
  [claim: string]: unknown;
}

export interface JwtVerificado {
  sub: string;
  userId: string;
  staffId?: string;
  userType?: string;
  roles: string[];
  permissions: string[];
  iss: string;
  iat?: number;
  exp: number;
  nbf?: number;
  mustChangePassword?: boolean;
  payload: JwtPayload;
}

export interface OpcionesVerificacionJwt {
  secret?: string;
  lanzarEnPasswordTemporal?: boolean;
}

export interface IdentidadEvaluacionAdmin {
  userType?: string;
  roles?: readonly string[];
  permissions?: readonly string[];
}

export function obtenerJwtSecret(secretExplicito?: string): string | null {
  const candidato = secretExplicito ?? process.env.JWT_SECRET;
  if (typeof candidato !== 'string') {
    return null;
  }
  const limpio = candidato.trim();
  return limpio.length > 0 ? limpio : null;
}

/**
 * HALL-03 / RNF-007: fuerza fail-fast al arrancar la API si falta `JWT_SECRET`.
 */
export function exigirJwtSecretConfigurado(secretExplicito?: string): string {
  const secreto = obtenerJwtSecret(secretExplicito);
  if (!secreto) {
    throw new Error(
      'Configuración inválida: la variable de entorno JWT_SECRET es obligatoria y no puede estar vacía',
    );
  }
  return secreto;
}

/**
 * HALL-04 / SPEC §1.1: evaluación canónica de bypass administrativo compartida entre
 * REST (IdentityGuard / PermissionsGuard) y WebSocket (SalaWebSocketGateway).
 */
export function esAdminIdentidad(identidad: IdentidadEvaluacionAdmin | null | undefined): boolean {
  if (!identidad) {
    return false;
  }
  if (
    typeof identidad.userType === 'string' &&
    identidad.userType.trim().toUpperCase() === 'ADMIN'
  ) {
    return true;
  }
  if (
    Array.isArray(identidad.roles) &&
    identidad.roles.some((rol) => {
      const upper = typeof rol === 'string' ? rol.trim().toUpperCase() : '';
      return upper === 'ADMINISTRADOR' || upper === 'ADMIN';
    })
  ) {
    return true;
  }
  return (
    Array.isArray(identidad.permissions) &&
    identidad.permissions.some((perm) => typeof perm === 'string' && perm.trim() === '*')
  );
}

export function esUuidV4Valido(valor: unknown): valor is string {
  if (typeof valor !== 'string') {
    return false;
  }
  const limpio = valor.trim();
  return (
    gatewayAuthHeadersSchema.shape['x-user-id'].safeParse(limpio).success &&
    PATRON_UUID_V4.test(limpio)
  );
}

export function esRolCanonicoValido(rol: unknown): rol is string {
  if (typeof rol !== 'string') {
    return false;
  }
  return roleSchema.safeParse(rol.trim()).success;
}

export function parsearListaSeparadaPorComas(valor: string | undefined): string[] {
  if (!valor) {
    return [];
  }
  return valor
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function parsearListaClaim(valor: unknown): string[] {
  if (Array.isArray(valor)) {
    return valor
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (typeof valor === 'string') {
    return parsearListaSeparadaPorComas(valor);
  }
  return [];
}

export function extraerRolesValidos(valor: unknown): string[] {
  return parsearListaClaim(valor).filter((rol) => esRolCanonicoValido(rol));
}

export function normalizarBearerToken(valor: unknown): string | null {
  if (typeof valor !== 'string') {
    return null;
  }
  const limpio = valor.trim();
  if (!limpio) {
    return null;
  }
  if (limpio.toLowerCase().startsWith('bearer ')) {
    const sinPrefijo = limpio.slice(7).trim();
    return sinPrefijo.length > 0 && !/\s/.test(sinPrefijo) ? sinPrefijo : null;
  }
  return !/\s/.test(limpio) ? limpio : null;
}

function decodificarJsonBase64Url<T>(segmento: string): T | null {
  try {
    const json = Buffer.from(segmento, 'base64url').toString('utf-8');
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

function verificarFirmaHs256(
  headerSegmento: string,
  payloadSegmento: string,
  firmaSegmento: string,
  secreto: string,
): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(firmaSegmento)) {
    return false;
  }
  const firmaEsperada = createHmac('sha256', secreto)
    .update(`${headerSegmento}.${payloadSegmento}`)
    .digest();
  const firmaRecibida = Buffer.from(firmaSegmento, 'base64url');

  if (firmaRecibida.length !== firmaEsperada.length) {
    return false;
  }
  return timingSafeEqual(firmaRecibida, firmaEsperada);
}

/**
 * HALL-12: exige obligatoriamente claim `exp` numérico finito vigente y respeta `nbf` si existe.
 */
function validarTiemposJwt(payload: JwtPayload, ahoraSegundos: number): number | null {
  if (
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    ahoraSegundos >= payload.exp
  ) {
    return null;
  }
  if (payload.nbf !== undefined) {
    if (
      typeof payload.nbf !== 'number' ||
      !Number.isFinite(payload.nbf) ||
      ahoraSegundos < payload.nbf
    ) {
      return null;
    }
  }
  return payload.exp;
}

function extraerPartesJwtHs256(token: string | null | undefined): [string, string, string] | null {
  const tokenNormalizado = normalizarBearerToken(token);
  if (!tokenNormalizado) {
    return null;
  }
  const partes = tokenNormalizado.split('.');
  if (partes.length !== 3 || partes.some((p) => p.length === 0)) {
    return null;
  }
  const [headerB64, payloadB64, firmaB64] = partes;
  const header = decodificarJsonBase64Url<JwtHeader>(headerB64);
  if (header?.alg !== 'HS256') {
    return null;
  }
  return [headerB64, payloadB64, firmaB64];
}

function extraerSubValido(payload: JwtPayload): string | null {
  const candidato =
    typeof payload.sub === 'string' && payload.sub.trim().length > 0
      ? payload.sub.trim()
      : typeof payload.userId === 'string' && payload.userId.trim().length > 0
        ? payload.userId.trim()
        : '';
  return esUuidV4Valido(candidato) ? candidato : null;
}

function extraerStaffId(valor: unknown): string | undefined {
  if (typeof valor === 'string' && valor.trim().length > 0) {
    return valor.trim();
  }
  if (typeof valor === 'number' && Number.isFinite(valor)) {
    return String(valor);
  }
  return undefined;
}

function extraerUserType(valor: unknown): string | undefined {
  if (typeof valor !== 'string') {
    return undefined;
  }
  const limpio = valor.trim().toUpperCase();
  return limpio.length > 0 ? limpio : undefined;
}

export function lanzarErrorPasswordTemporal(): never {
  throw new DomainException(
    HttpStatus.FORBIDDEN,
    CODIGO_ERROR.PASSWORD_CHANGE_REQUIRED,
    'Se requiere cambio de contraseña provisional antes de operar en el módulo',
  );
}

/**
 * Valida un token JWT con algoritmo HS256 (SPEC.md §1, §6.2, ADR-007, HALL-03, HALL-04, HALL-12):
 * - Secreto obligatorio desde `opciones.secret` o `process.env.JWT_SECRET` (sin fallback embebido)
 * - `alg === 'HS256'` e `iss === 'urn:fmat:restaurant:auth'`
 * - Vigencia estricta (`exp` obligatorio, `nbf` respetado)
 * - `sub` (o `userId`) como UUID v4 válido
 * - Extracción de `userType`, `roles` y `permissions`
 * - Rechazo de `mustChangePassword === true`
 */
export function verificarJwtHs256(
  token: string | null | undefined,
  opciones: OpcionesVerificacionJwt = {},
): JwtVerificado | null {
  const partes = extraerPartesJwtHs256(token);
  const secreto = obtenerJwtSecret(opciones.secret);
  if (!partes || !secreto) {
    return null;
  }

  const [headerB64, payloadB64, firmaB64] = partes;
  if (!verificarFirmaHs256(headerB64, payloadB64, firmaB64, secreto)) {
    return null;
  }

  const payload = decodificarJsonBase64Url<JwtPayload>(payloadB64);
  if (payload?.iss !== JWT_ISSUER) {
    return null;
  }

  const exp = validarTiemposJwt(payload, Math.floor(Date.now() / 1000));
  const rawSub = extraerSubValido(payload);
  if (exp === null || !rawSub) {
    return null;
  }

  if (payload.mustChangePassword === true) {
    if (opciones.lanzarEnPasswordTemporal) {
      lanzarErrorPasswordTemporal();
    }
    return null;
  }

  return {
    sub: rawSub,
    userId: rawSub,
    staffId: extraerStaffId(payload.staffId),
    userType: extraerUserType(payload.userType),
    roles: extraerRolesValidos(payload.roles ?? payload.role),
    permissions: parsearListaClaim(payload.permissions),
    iss: JWT_ISSUER,
    iat: typeof payload.iat === 'number' ? payload.iat : undefined,
    exp,
    nbf: typeof payload.nbf === 'number' ? payload.nbf : undefined,
    mustChangePassword: false,
    payload,
  };
}

/**
 * Firma un token JWT con algoritmo HS256 (requiere secreto explícito o `JWT_SECRET` en entorno).
 */
export function firmarJwtHs256(
  payload: Record<string, unknown>,
  secret?: string,
  header?: Record<string, unknown>,
): string {
  const secretoEfectivo = exigirJwtSecretConfigurado(secret);
  const headerEfectivo = header ?? { alg: 'HS256', typ: 'JWT' };
  const headerB64 = Buffer.from(JSON.stringify(headerEfectivo), 'utf-8').toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const firmaB64 = createHmac('sha256', secretoEfectivo)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');
  return `${headerB64}.${payloadB64}.${firmaB64}`;
}
