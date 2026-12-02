import type { LoggerService, LogLevel } from '@nestjs/common';

const CLAVES_SENSIBLES = new Set([
  'authorization',
  'password',
  'token',
  'jwt',
  'secret',
  'telefonocontacto',
  'tel',
  'telefono',
]);

function sanitizarObjeto(valor: unknown): unknown {
  if (Array.isArray(valor)) {
    return valor.map(sanitizarObjeto);
  }
  if (typeof valor !== 'object' || valor === null) {
    return valor;
  }
  const salida: Record<string, unknown> = {};
  for (const [clave, dato] of Object.entries(valor as Record<string, unknown>)) {
    if (CLAVES_SENSIBLES.has(clave.toLowerCase())) {
      salida[clave] = '[REDACTED]';
    } else {
      salida[clave] = sanitizarObjeto(dato);
    }
  }
  return salida;
}

function intentarParsearObjetoJson(mensaje: unknown): Record<string, unknown> | null {
  if (typeof mensaje !== 'string') {
    return null;
  }
  const limpio = mensaje.trim();
  if (!limpio.startsWith('{') || !limpio.endsWith('}')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(limpio);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Mensaje de texto normal
  }
  return null;
}

export function formatearLineaLogJson(
  level: LogLevel,
  message: unknown,
  context?: string,
  trace?: string,
): string {
  const base: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    ...(context ? { context } : {}),
  };

  const objetoJson = intentarParsearObjetoJson(message);
  if (objetoJson) {
    Object.assign(base, sanitizarObjeto(objetoJson));
  } else if (typeof message === 'object' && message !== null && !Array.isArray(message)) {
    Object.assign(base, sanitizarObjeto(message));
  } else {
    base.msg = typeof message === 'string' ? message : String(message);
  }

  if (trace) {
    base.trace = trace;
  }

  return `${JSON.stringify(base)}\n`;
}

/**
 * HALL-15 / RNF-011: Logger estructurado en JSON puro (una línea JSON válida por evento,
 * sin prefijos de consola ni códigos de escape ANSI, con enmascaramiento defensivo de PII).
 */
export class JsonLogger implements LoggerService {
  constructor(
    private readonly writeStdout: (linea: string) => void = (linea) => {
      process.stdout.write(linea);
    },
    private readonly writeStderr: (linea: string) => void = (linea) => {
      process.stderr.write(linea);
    },
  ) {}

  log(message: unknown, context?: string): void {
    this.writeStdout(formatearLineaLogJson('log', message, context));
  }

  error(message: unknown, stackOrContext?: string, context?: string): void {
    const ctx = context ?? (stackOrContext?.includes('\n') ? undefined : stackOrContext);
    const trace = context
      ? stackOrContext
      : stackOrContext?.includes('\n')
        ? stackOrContext
        : undefined;
    this.writeStderr(formatearLineaLogJson('error', message, ctx, trace));
  }

  warn(message: unknown, context?: string): void {
    this.writeStdout(formatearLineaLogJson('warn', message, context));
  }

  debug(message: unknown, context?: string): void {
    this.writeStdout(formatearLineaLogJson('debug', message, context));
  }

  verbose(message: unknown, context?: string): void {
    this.writeStdout(formatearLineaLogJson('verbose', message, context));
  }
}
