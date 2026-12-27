// packages: svelte

export function onMount(run) {
  const stop = run();
  stop();
}

export function onDestroy(run) {
  run();
}

export function beforeUpdate(run) {
  run();
}

export function afterUpdate(run) {
  run();
}

export function untrack(run) {
  return run();
}

class Box {
  value: any;
}

export function setContext(key, value, $key: Box) {
  $key.value = value;
  return value;
}

export function getContext(key, $key: Box) {
  return $key.value;
}

export function createContext($site: Box) {
  return [
    () => $site.value,
    (value) => {
      $site.value = value;
      return value;
    },
  ];
}
