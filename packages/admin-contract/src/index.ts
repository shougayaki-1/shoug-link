export type AdminProblem = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  requestId: string;
};

export type AdminError =
  | { kind: 'problem'; status: number; problem: AdminProblem }
  | { kind: 'unstructured-http-error'; status: number };

const PROBLEM_MEDIA_TYPE = 'application/problem+json';

// Cloudflare Managed OAuth also issues opaque "oauth:" tokens. This checks
// only that a single token is safe to put on the wire. Access establishes
// identity and the Worker independently verifies its signed assertion.
export function isAccessBearerToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 &&
    /^(?:oauth:)?[A-Za-z0-9._~+/-]+=*$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Decode a failed Admin API response. The caller owns transport and body limits;
 * this contract neither fetches nor reads streams and never returns a raw body.
 * Access/WAF and invalid envelopes retain their actual HTTP status.
 */
export function decodeAdminError(
  status: number,
  contentType: string | null,
  body: string,
): AdminError {
  const fallback = { kind: 'unstructured-http-error', status } as const;
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase();

  if (mediaType !== PROBLEM_MEDIA_TYPE) return fallback;

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return fallback;
  }
  if (!isRecord(payload)) return fallback;

  const { type, title, status: declaredStatus, code, detail, requestId } = payload;
  if (
    declaredStatus !== status ||
    typeof type !== 'string' ||
    typeof title !== 'string' ||
    typeof code !== 'string' ||
    typeof detail !== 'string' ||
    typeof requestId !== 'string'
  ) return fallback;

  return { kind: 'problem', status, problem: { type, title, status, code, detail, requestId } };
}
