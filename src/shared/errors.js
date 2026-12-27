export class AppError extends Error {
  constructor(code, message, { httpStatus = 400, retryable = false, details = undefined } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
    this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export function toToolError(err) {
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
    };
  }
  if (err?.code === 'SQLITE_BUSY' || err?.code === 'SQLITE_LOCKED') {
    return {
      code: 'DB_BUSY',
      message: 'Database is busy, please retry.',
      retryable: true,
    };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: err?.message || 'Unexpected internal error',
    retryable: false,
  };
}
