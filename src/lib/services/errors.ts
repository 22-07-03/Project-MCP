// One error type for the whole backend. `code` is stable and machine-readable (the AI agent and
// tests can branch on it); `message` is written so an AI model knows what to do next.
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export const notFound = (what: string, id: string) => new AppError("NOT_FOUND", `${what} ${id} was not found.`, 404);
