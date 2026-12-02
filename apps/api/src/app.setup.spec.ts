import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import {
  aplicarCabecerasSeguridad,
  configurarApp,
  LIMITE_CUERPO_JSON,
  PREFIJO_GLOBAL,
} from './app.setup';

describe('configurarApp (INT-001, SPEC §1, HALL-18)', () => {
  it('deshabilita x-powered-by, registra cabeceras de seguridad, límite de cuerpo, prefijo global y filtro de excepciones', () => {
    const appMock = {
      disable: jest.fn(),
      use: jest.fn(),
      useBodyParser: jest.fn(),
      setGlobalPrefix: jest.fn(),
      useGlobalFilters: jest.fn(),
    } as unknown as jest.Mocked<NestExpressApplication>;

    configurarApp(appMock);

    expect(appMock.disable).toHaveBeenCalledWith('x-powered-by');
    expect(appMock.use).toHaveBeenCalledWith(aplicarCabecerasSeguridad);
    expect(appMock.useBodyParser).toHaveBeenCalledWith('json', {
      limit: LIMITE_CUERPO_JSON,
    });
    expect(appMock.setGlobalPrefix).toHaveBeenCalledWith(PREFIJO_GLOBAL, {
      exclude: ['health', 'api/v1/floor/health'],
    });
    expect(appMock.useGlobalFilters).toHaveBeenCalledWith(expect.any(AllExceptionsFilter));
  });

  it('aplicarCabecerasSeguridad inyecta X-Content-Type-Options, X-Frame-Options y Referrer-Policy (HALL-18)', () => {
    const setHeader = jest.fn();
    const next = jest.fn() as unknown as NextFunction;

    aplicarCabecerasSeguridad({} as Request, { setHeader } as unknown as Response, next);

    expect(setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(setHeader).toHaveBeenCalledWith('X-Frame-Options', 'DENY');
    expect(setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('exporta el prefijo global con fallback a api/v1/floor si GLOBAL_PREFIX no está definido', () => {
    expect(PREFIJO_GLOBAL).toBe(process.env.GLOBAL_PREFIX || 'api/v1/floor');
  });
});
