import { HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CODIGO_ERROR } from './codigos-error';
import { DomainException } from './domain.exception';

interface ReglaTraduccion {
  /** Nombre de la restricción o índice tal como lo crea la migración. */
  restriccion: string;
  /** Campo con el que Prisma reporta un P2002 sobre un índice único parcial. */
  campoUnico?: string;
  codigo: string;
  mensaje: string;
}

/** SPEC §9: violaciones de restricciones de BD se traducen a 409 con código de dominio. */
const REGLAS: readonly ReglaTraduccion[] = [
  {
    restriccion: 'mesa_numero_activo_uidx',
    campoUnico: 'numero_mesa',
    codigo: CODIGO_ERROR.NUMERO_MESA_DUPLICADO,
    mensaje: 'Ya existe una mesa activa con ese número',
  },
  {
    restriccion: 'reserva_no_solapada_excl',
    codigo: CODIGO_ERROR.RESERVA_SOLAPADA,
    mensaje: 'La mesa ya tiene una reserva confirmada que se cruza con ese horario',
  },
  {
    restriccion: 'asignacion_mesa_activa_uidx',
    campoUnico: 'id_mesa',
    codigo: CODIGO_ERROR.TRANSICION_INVALIDA,
    mensaje: 'La asignación de mesero de la mesa fue modificada concurrentemente',
  },
];

function esErrorPrisma(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError | Prisma.PrismaClientUnknownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError
  );
}

function coincide(regla: ReglaTraduccion, error: Error): boolean {
  if (error.message.includes(regla.restriccion)) return true;
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== 'P2002' || !regla.campoUnico) return false;
  return JSON.stringify(error.meta?.target ?? '').includes(regla.campoUnico);
}

function esErrorByteNuloUtf8(error: Error): boolean {
  const msg = error.message.toLowerCase();
  return (
    msg.includes('22021') ||
    msg.includes('invalid byte sequence for encoding') ||
    msg.includes('0x00')
  );
}

/** Devuelve el 409/400 de dominio equivalente, o null si el error no es una restricción conocida. */
export function traducirErrorPrisma(error: unknown): DomainException | null {
  if (!esErrorPrisma(error)) return null;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2020') {
    return new DomainException(
      HttpStatus.BAD_REQUEST,
      CODIGO_ERROR.VALIDACION,
      'El valor numérico excede el rango permitido',
    );
  }
  if (esErrorByteNuloUtf8(error)) {
    return new DomainException(
      HttpStatus.BAD_REQUEST,
      CODIGO_ERROR.VALIDACION,
      'La solicitud contiene caracteres inválidos',
    );
  }
  const regla = REGLAS.find((candidata) => coincide(candidata, error));
  if (!regla) return null;
  return new DomainException(HttpStatus.CONFLICT, regla.codigo, regla.mensaje);
}
