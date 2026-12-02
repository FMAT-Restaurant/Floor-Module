import { CanActivate, ExecutionContext, HttpStatus, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY } from '../auth/auth.decorators';
import { esAdminIdentidad } from '../auth/jwt-hs256.util';
import { CODIGO_ERROR } from '../errors/codigos-error';
import { DomainException } from '../errors/domain.exception';
import type { RequestConIdentidad } from './identity.guard';

/**
 * Guard de autorización PBAC estricta para integración con Kong y Auth-Backend
 * (SPEC §1.1, HALL-04, HALL-16):
 * - Respeta `@Public()`.
 * - Aplica deny-by-default si el endpoint no declara `@RequirePermissions(...)`.
 * - Confía exclusivamente en `request.user` validado por `IdentityGuard` (sin fallback a headers crudos).
 * - Otorga bypass total si `userType === 'ADMIN'`, `permissions.includes('*')` o el rol es `ADMINISTRADOR`/`ADMIN`.
 * - Verifica que `permissions` contenga todos los permisos requeridos en formato `modulo:recurso:accion`.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly reflector: Reflector;

  constructor(@Optional() reflector?: Reflector) {
    this.reflector = reflector ?? new Reflector();
  }

  canActivate(context: ExecutionContext): boolean {
    const esPublico = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (esPublico) {
      return true;
    }

    const permisosRequeridos = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!permisosRequeridos || permisosRequeridos.length === 0) {
      throw new DomainException(
        HttpStatus.FORBIDDEN,
        CODIGO_ERROR.NO_AUTORIZADO,
        'No cuentas con los permisos necesarios para realizar esta acción',
        { permisosRequeridos: [] },
      );
    }

    const request = context.switchToHttp().getRequest<RequestConIdentidad>();
    const usuario = request?.user;
    if (!usuario) {
      throw new DomainException(
        HttpStatus.FORBIDDEN,
        CODIGO_ERROR.NO_AUTORIZADO,
        'No cuentas con los permisos necesarios para realizar esta acción',
        { permisosRequeridos },
      );
    }

    if (esAdminIdentidad(usuario)) {
      return true;
    }

    const permissions = Array.isArray(usuario.permissions) ? usuario.permissions : [];
    const tienePermisos = permisosRequeridos.every((permiso) => permissions.includes(permiso));
    if (!tienePermisos) {
      throw new DomainException(
        HttpStatus.FORBIDDEN,
        CODIGO_ERROR.NO_AUTORIZADO,
        'No cuentas con los permisos necesarios para realizar esta acción',
        { permisosRequeridos },
      );
    }

    return true;
  }
}
