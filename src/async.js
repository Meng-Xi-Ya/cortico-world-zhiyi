// Bound response readers and adapters that are slow to acknowledge cancellation.
export function cancellable(signal, call) {
  signal.throwIfAborted();
  let listener;
  const interrupted = new Promise((_, reject) => {
    listener = () => reject(signal.reason);
    signal.addEventListener('abort', listener, { once: true });
  });
  let operation;
  try {
    operation = call();
  } catch (e) {
    operation = Promise.reject(e);
  }
  return Promise.race([interrupted, operation]).finally(() => signal.removeEventListener('abort', listener));
}
