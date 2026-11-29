export type Closer = () => void | Promise<void>;

/** Runs closers newest first; every one runs even when an earlier one throws. */
export async function runClosers(closers: Closer[]): Promise<void> {
  const errors: unknown[] = [];
  for (const close of closers.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "heel did not shut down cleanly");
}
