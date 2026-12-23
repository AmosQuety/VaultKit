import type { ApiErrorCode } from '@vaultkit/shared';

/** An error that maps straight onto VaultKit's standard error response. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode | string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'VALIDATION_ERROR', message, details);
export const unauthorized = (message = 'Missing or invalid access token', code = 'INVALID_TOKEN') => new AppError(401, code, message);
export const forbidden = (message: string, code = 'INSUFFICIENT_PERMISSION') => new AppError(403, code, message);
export const notFound = (what = 'Resource') => new AppError(404, 'RESOURCE_NOT_FOUND', `${what} not found`);
export const conflict = (message: string, code = 'CONFLICT', details?: unknown) => new AppError(409, code, message, details);
export const gone = (message: string, code: 'LINK_EXPIRED' | 'LINK_REVOKED') => new AppError(410, code, message);
