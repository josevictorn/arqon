/**
 * Runs a synchronous `fn` as an async method would: its value resolves and
 * its exception rejects. Lets in-memory fakes keep the promise semantics of
 * the real adapters without an `async` that awaits nothing.
 */
export const settle = <T>(fn: () => T): Promise<T> => {
  try {
    return Promise.resolve(fn());
  } catch (error) {
    return Promise.reject(error);
  }
};
