import type { ErrorCode } from './types.js';

class PenpalError extends Error {
  public code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PenpalError';
    this.code = code;
  }
}

export const wrapError = (code: ErrorCode, cause: unknown): PenpalError => {
  const message =
    typeof cause === 'string' ? cause : ((cause as Error)?.message ?? code);

  return new PenpalError(code, message, { cause });
};

export default PenpalError;
