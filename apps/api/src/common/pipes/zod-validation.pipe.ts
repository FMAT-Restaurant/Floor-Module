import { HttpStatus, Injectable, PipeTransform } from '@nestjs/common';
import { CODIGO_ERROR } from '../errors/codigos-error';
import { DomainException } from '../errors/domain.exception';

interface IncidenciaValidacion {
  code?: string;
  keys?: ReadonlyArray<string>;
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

interface ErrorCampoNormalizado {
  campo: string;
  mensaje: string;
}

/**
 * Forma mínima de un schema de Zod. Se tipa de forma estructural porque `zod` es dependencia
 * de @floor/shared y no de la API; así no hay que agregar paquetes nuevos.
 */
export interface EsquemaValidable {
  safeParse(valor: unknown): {
    success: boolean;
    data?: unknown;
    error?: { issues: ReadonlyArray<IncidenciaValidacion> };
  };
}

/**
 * HALL-06: busca recursivamente bytes nulos (`\u0000`) en cualquier cadena del payload/query/params
 * antes de alcanzar PostgreSQL (que lanzaría error 22021 / HTTP 500).
 */
function buscarCamposConByteNulo(valor: unknown, ruta: string[] = []): ErrorCampoNormalizado[] {
  if (typeof valor === 'string') {
    if (valor.includes('\0')) {
      return [
        {
          campo: ruta.join('.'),
          mensaje: 'El texto no puede contener caracteres nulos',
        },
      ];
    }
    return [];
  }
  if (Array.isArray(valor)) {
    return valor.flatMap((item, idx) => buscarCamposConByteNulo(item, [...ruta, String(idx)]));
  }
  if (typeof valor === 'object' && valor !== null) {
    return Object.entries(valor as Record<string, unknown>).flatMap(([clave, dato]) =>
      buscarCamposConByteNulo(dato, [...ruta, clave]),
    );
  }
  return [];
}

/**
 * HALL-22: mapea incidencias de Zod al formato normalizado en español, asignando el nombre
 * exacto de cada clave desconocida cuando se rechaza por whitelist (`unrecognized_keys`).
 */
function normalizarIncidencia(incidencia: IncidenciaValidacion): ErrorCampoNormalizado[] {
  const prefijoRuta = incidencia.path.map(String);
  if (
    incidencia.code === 'unrecognized_keys' &&
    Array.isArray(incidencia.keys) &&
    incidencia.keys.length > 0
  ) {
    return incidencia.keys.map((clave) => ({
      campo: [...prefijoRuta, clave].join('.'),
      mensaje: `La propiedad '${clave}' no está permitida`,
    }));
  }
  return [
    {
      campo: prefijoRuta.join('.'),
      mensaje: incidencia.message,
    },
  ];
}

/** Valida body, query o params con los schemas de @floor/shared (única fuente de contratos). */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly esquema: EsquemaValidable) {}

  transform(valor: unknown): unknown {
    const erroresByteNulo = buscarCamposConByteNulo(valor);
    if (erroresByteNulo.length > 0) {
      throw new DomainException(
        HttpStatus.BAD_REQUEST,
        CODIGO_ERROR.VALIDACION,
        'La solicitud contiene datos inválidos',
        { errores: erroresByteNulo },
      );
    }

    const resultado = this.esquema.safeParse(valor);
    if (resultado.success) {
      return resultado.data;
    }

    const errores = (resultado.error?.issues ?? []).flatMap(normalizarIncidencia);
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      CODIGO_ERROR.VALIDACION,
      'La solicitud contiene datos inválidos',
      { errores },
    );
  }
}
