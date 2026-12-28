const ID = /^[a-zA-Z0-9_-]{16,80}$/;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}
