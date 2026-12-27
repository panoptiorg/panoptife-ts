// packages: vue @vue/reactivity @vue/runtime-core

class Ref {
  value: any;
}

export { Ref, Ref as ShallowRef, Ref as ComputedRef, Ref as WritableComputedRef };

export function ref(first) {
  const r = new Ref();
  r.value = first;
  return r;
}

export function shallowRef(first) {
  return ref(first);
}

export function computed(read, $site: Ref) {
  $site.value = typeof read === 'function' ? read() : read.get();
  return $site;
}

export function unref(r) {
  return $maybe ? r.value : r;
}

export function toValue(r) {
  if (typeof r === 'function') return r();
  return $maybe ? r.value : r;
}

export function toRef(object, key) {
  return ref(key === undefined ? object : object[key]);
}

export function toRefs(object) {
  const refs = {};
  for (const key of Object.keys(object)) refs[key] = ref(object[key]);
  return refs;
}

export function reactive(object) {
  return object;
}
export function shallowReactive(object) {
  return object;
}
export function readonly(object) {
  return object;
}
export function toRaw(object) {
  return object;
}

export function watch(what, run) {
  const now = toValue(what);
  run(now, now);
  return () => {};
}

export function watchEffect(run) {
  run();
  return () => {};
}
