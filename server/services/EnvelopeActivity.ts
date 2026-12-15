// The deployed app has one Node process. Track outstanding work until the
// handler settles (even if the client disconnects). Never keep a database
// connection checked out during mail or partner I/O. Database row locks and
// conditional updates separately protect durable transitions and claims.
const active = new Map<number, number>();
const closing = new Map<number, Promise<unknown>>();

export async function duringEnvelopeActivity<T>(id: number, run: () => Promise<T>): Promise<T> {
  // Read the current envelope *after* a racing cancellation has committed.
  while (closing.has(id)) await closing.get(id);
  active.set(id, (active.get(id) ?? 0) + 1);
  try {
    return await run();
  } finally {
    const remaining = (active.get(id) ?? 1) - 1;
    if (remaining) active.set(id, remaining);
    else active.delete(id);
  }
}

export async function closeWhenIdle<T>(id: number, commit: () => Promise<T>): Promise<T> {
  if (active.has(id) || closing.has(id)) {
    throw Object.assign(new Error("An envelope action is in progress. Refresh and try again shortly."), { status: 409 });
  }
  const result = Promise.resolve().then(commit);
  closing.set(id, result.then(() => undefined, () => undefined));
  try {
    return await result;
  } finally {
    closing.delete(id);
  }
}
