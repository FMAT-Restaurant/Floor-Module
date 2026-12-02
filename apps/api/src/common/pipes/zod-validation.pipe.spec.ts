import { actualizarMesaSchema, crearMesaSchema, listarMesasQuerySchema } from '@floor/shared';
import { CODIGO_ERROR } from '../errors/codigos-error';
import { DomainException } from '../errors/domain.exception';
import { ZodValidationPipe } from './zod-validation.pipe';

function capturar(accion: () => unknown): DomainException {
  try {
    accion();
  } catch (error) {
    return error as DomainException;
  }
  throw new Error('Se esperaba una excepción de validación');
}

describe('ZodValidationPipe (SPEC §8)', () => {
  it('devuelve los datos parseados cuando son válidos', () => {
    const pipe = new ZodValidationPipe(crearMesaSchema);

    expect(pipe.transform({ numeroMesa: 1, capacidad: 4, zona: '  Terraza ' })).toEqual({
      numeroMesa: 1,
      capacidad: 4,
      zona: 'Terraza',
    });
  });

  it('rechaza con 400 VALIDACION e indica el campo inválido', () => {
    const pipe = new ZodValidationPipe(crearMesaSchema);

    const error = capturar(() => pipe.transform({ numeroMesa: 0, capacidad: 4, zona: 'Bar' }));

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: CODIGO_ERROR.VALIDACION,
      details: { errores: [expect.objectContaining({ campo: 'numeroMesa' })] },
    });
  });

  it('HALL-22: rechaza propiedades desconocidas (whitelist) indicando el nombre exacto en campo y mensaje en español', () => {
    const pipe = new ZodValidationPipe(crearMesaSchema);

    const error = capturar(() =>
      pipe.transform({ numeroMesa: 1, capacidad: 4, zona: 'Bar', estadoFisico: 'Ocupada' }),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: CODIGO_ERROR.VALIDACION,
      details: {
        errores: [
          {
            campo: 'estadoFisico',
            mensaje: "La propiedad 'estadoFisico' no está permitida",
          },
        ],
      },
    });
  });

  it('HALL-06: rechaza bytes nulos (\\u0000) en campos de texto con 400 VALIDACION (nunca 500)', () => {
    const pipe = new ZodValidationPipe(crearMesaSchema);

    const error = capturar(() =>
      pipe.transform({ numeroMesa: 1, capacidad: 4, zona: 'Terraza\u0000VIP' }),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: CODIGO_ERROR.VALIDACION,
      details: {
        errores: [
          expect.objectContaining({
            campo: 'zona',
          }),
        ],
      },
    });
  });

  it('PATCH sin ningún campo es inválido', () => {
    const pipe = new ZodValidationPipe(actualizarMesaSchema);

    expect(capturar(() => pipe.transform({})).getStatus()).toBe(400);
  });

  it('en la query, incluirInactivas vale false por defecto', () => {
    const pipe = new ZodValidationPipe(listarMesasQuerySchema);

    expect(pipe.transform({})).toEqual({ incluirInactivas: false });
  });
});
