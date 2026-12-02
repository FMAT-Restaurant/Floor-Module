import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';

/** INT-001 / SPEC §1: base path `/api/v1/floor` (con fallback de desarrollo `/sala`). */
export const PREFIJO_GLOBAL = process.env.GLOBAL_PREFIX || 'api/v1/floor';

/** SPEC §1: tamaño máximo de request 64 KB → 413. */
export const LIMITE_CUERPO_JSON = '64kb';

/**
 * HALL-18: cabeceras de endurecimiento HTTP básicas para respuestas de la API.
 */
export function aplicarCabecerasSeguridad(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

/**
 * Configuración común de la aplicación. La usan main.ts y las pruebas de integración HTTP,
 * así que ambos arrancan con el mismo prefijo, límite de cuerpo, cabeceras y filtro de errores.
 * Requiere crear la app con `{ bodyParser: false }`.
 */
export function configurarApp(app: NestExpressApplication): void {
  if (typeof app.disable === 'function') {
    app.disable('x-powered-by');
  }
  if (typeof app.use === 'function') {
    app.use(aplicarCabecerasSeguridad);
  }
  app.useBodyParser('json', { limit: LIMITE_CUERPO_JSON });
  app.setGlobalPrefix(PREFIJO_GLOBAL, { exclude: ['health', 'api/v1/floor/health'] });
  app.useGlobalFilters(new AllExceptionsFilter());
}
