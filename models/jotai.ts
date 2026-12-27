// packages: jotai jotai/vanilla jotai/react

class Atom {
  value: any;
  read: any;
  write: any;
}

export { Atom, Atom as PrimitiveAtom, Atom as WritableAtom };

export function atom(read, write, $site: Atom) {
  if ($maybe) $site.value = read;
  $site.read = read;
  $site.write = write;
  return $site;
}

export function atom$again($site: Atom) {
  const now = $site.read(read);
  if ($maybe) $site.value = now;
}

function read(a) {
  return a.value;
}

function write(a, value, second) {
  a.write(read, write, value, second);
  a.value = typeof value === 'function' ? value(a.value) : value;
}

export function useAtomValue(a) {
  return a.value;
}

export function useSetAtom(a) {
  return (value, second) => write(a, value, second);
}

export function useAtom(a) {
  return [a.value, (value, second) => write(a, value, second)];
}

class Store {
  get(a) {
    return a.value;
  }
  set(a, value, second) {
    write(a, value, second);
  }
  sub(a, run) {
    run();
    return () => {};
  }
}

export { Store };

export function createStore() {
  return new Store();
}

export function getDefaultStore() {
  return new Store();
}
