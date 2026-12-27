// packages: immer

/** `produce(recipe)` makes a function that gets the state later. */
export function produce$1(recipe) {
  return (state, a, b, c) => recipe(state, a, b, c) ?? state;
}
export { produce$1 as default$1 };
