// packages: @sveltejs/kit/hooks

/** All handlers get the same request, one after the other. */
export function sequence(...handlers) {
  return async ({ event, resolve }) => {
    for (const handle of handlers) handle({ event, resolve });
    return resolve(event);
  };
}
