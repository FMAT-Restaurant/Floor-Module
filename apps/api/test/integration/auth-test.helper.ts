import {
  firmarJwtHs256,
  HEADER_GATEWAY_SECRET,
  JWT_ISSUER,
} from '../../src/common/guards/identity.guard';

export const INTEGRATION_JWT_SECRET =
  process.env.JWT_SECRET?.trim() || 'integration-test-jwt-secret-2026-only';
export const INTEGRATION_GATEWAY_SECRET =
  process.env.GATEWAY_SHARED_SECRET?.trim() || 'integration-test-gateway-secret-2026-only';

export function configurarSecretosIntegracion(): void {
  process.env.JWT_SECRET = INTEGRATION_JWT_SECRET;
  process.env.GATEWAY_SHARED_SECRET = INTEGRATION_GATEWAY_SECRET;
}

export function firmarJwtIntegracion(payload: Record<string, unknown>): string {
  configurarSecretosIntegracion();
  return firmarJwtHs256(
    {
      iss: JWT_ISSUER,
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...payload,
    },
    INTEGRATION_JWT_SECRET,
  );
}

export function cabecerasGatewayIntegracion(
  extra: Record<string, string> = {},
): Record<string, string> {
  configurarSecretosIntegracion();
  return {
    [HEADER_GATEWAY_SECRET]: INTEGRATION_GATEWAY_SECRET,
    ...extra,
  };
}
