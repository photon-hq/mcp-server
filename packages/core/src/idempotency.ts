/** The result field that reports the idempotency key a call sent. */
export const idempotencyKeyResultField = "idempotencyKey";

/** @internal The description of a keyed tool's optional key argument. */
export const idempotencyKeyArgumentDescription =
  "Optional. To retry this call, send the same key with the same arguments: the API returns the first result instead of creating a duplicate. Without a key the server generates one, and the result's idempotencyKey field reports the key that was sent.";

/**
 * @internal The description of the key argument when the operation's key
 * schema rejects some keys the server generates, so a call needs one.
 */
export const idempotencyKeyRequiredDescription =
  "Send a key: this operation's key format doesn't accept every key the server generates, so a call without one can fail. To retry this call, send the same key with the same arguments: the API returns the first result instead of creating a duplicate. The result's idempotencyKey field reports the key that was sent.";

/**
 * @internal Keys of the generated shape, 32 lowercase hexadecimal characters:
 * one of each digit throughout, and one mixing all of them.
 */
export const generatedIdempotencyKeySamples: readonly string[] = [
  ..."0123456789abcdef",
]
  .map((digit) => digit.repeat(32))
  .concat("0123456789abcdef".repeat(2));

/** @internal The description of the result field that reports the key. */
export function idempotencyKeyResultDescription(headerName: string): string {
  return `The ${headerName} this call sent. Retry with it in headers.${headerName} so that a repeat returns this result instead of creating a duplicate.`;
}
