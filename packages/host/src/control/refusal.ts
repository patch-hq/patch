/** A route's refusal: the status and body the caller is answered with. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: { error: string; message?: string } & Record<string, unknown>,
    readonly headers: Record<string, string> = {},
  ) {
    super(body.message ?? body.error);
  }
  get code(): string {
    return this.body.error;
  }
}

/** The `{error, message}` envelope; `detail` is an error or text. */
export const refuse = (status: number, code: string, detail?: unknown): Refusal =>
  new Refusal(status, {
    error: code,
    ...(detail === undefined
      ? {}
      : { message: detail instanceof Error ? detail.message : String(detail) }),
  });
