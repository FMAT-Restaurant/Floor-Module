import { formatearLineaLogJson, JsonLogger } from './json.logger';

describe('JsonLogger (HALL-15 · RNF-011)', () => {
  it('emite líneas JSON puras válidas sin prefijos de consola ni códigos ANSI', () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const logger = new JsonLogger(
      (linea) => stdout.push(linea),
      (linea) => stderr.push(linea),
    );

    logger.log('Servicio iniciado', 'Bootstrap');
    logger.warn(
      JSON.stringify({ msg: 'Acceso denegado', statusCode: 403, correlationId: 'c-1' }),
      'AllExceptionsFilter',
    );
    logger.error('Fallo inesperado', 'Error: boom\n  at test.ts:1', 'App');

    expect(stdout).toHaveLength(2);
    expect(stderr).toHaveLength(1);

    for (const linea of [...stdout, ...stderr]) {
      expect(linea.endsWith('\n')).toBe(true);
      expect(linea).not.toContain('\u001b[');
      expect(linea).not.toContain('[Nest]');
      expect(() => JSON.parse(linea)).not.toThrow();
    }

    const logWarn = JSON.parse(stdout[1]) as Record<string, unknown>;
    expect(logWarn).toMatchObject({
      level: 'warn',
      context: 'AllExceptionsFilter',
      msg: 'Acceso denegado',
      statusCode: 403,
      correlationId: 'c-1',
    });

    const logErr = JSON.parse(stderr[0]) as Record<string, unknown>;
    expect(logErr).toMatchObject({
      level: 'error',
      context: 'App',
      msg: 'Fallo inesperado',
    });
    expect(logErr.trace).toContain('Error: boom');
  });

  it('enmascara defensivamente campos sensibles / PII antes de serializar', () => {
    const linea = formatearLineaLogJson(
      'log',
      JSON.stringify({
        msg: 'Evento',
        telefonoContacto: '+52 999 111 2233',
        authorization: 'Bearer secreto',
        nested: { tel: '9991234567', ok: true },
      }),
      'Test',
    );
    const parsed = JSON.parse(linea) as Record<string, unknown>;
    expect(parsed.telefonoContacto).toBe('[REDACTED]');
    expect(parsed.authorization).toBe('[REDACTED]');
    expect((parsed.nested as Record<string, unknown>).tel).toBe('[REDACTED]');
    expect((parsed.nested as Record<string, unknown>).ok).toBe(true);
  });
});
