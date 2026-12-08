/** The result field that reports the idempotency key a call sent. */
export const idempotencyKeyResultField = "idempotencyKey";

/** @internal The description of a keyed tool's optional key argument. */
export const idempotencyKeyArgumentDescription =
  "Optional. To retry this call, send the same key with the same arguments: the API returns the first result instead of creating a duplicate. Without a key the server generates one, and the result's idempotencyKey field reports the key that was sent.";

/** @internal The description of the result field that reports the key. */
export function idempotencyKeyResultDescription(headerName: string): string {
  return `The ${headerName} this call sent. Retry with it in headers.${headerName} so that a repeat returns this result instead of creating a duplicate.`;
}
