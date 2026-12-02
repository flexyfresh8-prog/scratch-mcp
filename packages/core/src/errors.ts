export class ScratchMcpError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'SCRATCHMCP_ERROR',
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'ScratchMcpError';
  }
}

export function validationError(message: string, details?: unknown): ScratchMcpError {
  return new ScratchMcpError(message, 'VALIDATION_ERROR', details);
}

export function notFoundError(what: string, id: string): ScratchMcpError {
  return new ScratchMcpError(`${what} not found: ${id}`, 'NOT_FOUND');
}
