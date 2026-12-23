/** A failure the client can act on. Anything else is a 500 and is logged with full detail. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** A CHECK constraint failed (SQLSTATE 23514); matched by name so an unrelated check is never mistaken for it. */
export const isCheckViolation = (err: unknown, constraint: string): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as { code?: string }).code === '23514' &&
  (err as { constraint?: string }).constraint === constraint;

export const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
