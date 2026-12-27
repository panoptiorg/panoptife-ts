// packages: rxjs rxjs/operators

// An observable counts as the value that it gives (the rules say it). An
// operator is a function from the value before it to the value behind it.

function pipe1(this: any, a) {
  return a(this);
}
function pipe2(this: any, a, b) {
  return b(a(this));
}
function pipe3(this: any, a, b, c) {
  return c(b(a(this)));
}
function pipe4(this: any, a, b, c, d) {
  return d(c(b(a(this))));
}
function pipe5(this: any, a, b, c, d, e) {
  return e(d(c(b(a(this)))));
}
function pipe6(this: any, a, b, c, d, e, f) {
  return f(e(d(c(b(a(this))))));
}
function pipeAll(this: any, ...operators) {
  let value = this;
  for (const run of operators) value = run(value);
  return value;
}
export {
  pipe1 as 'Observable.pipe$1',
  pipe2 as 'Observable.pipe$2',
  pipe3 as 'Observable.pipe$3',
  pipe4 as 'Observable.pipe$4',
  pipe5 as 'Observable.pipe$5',
  pipe6 as 'Observable.pipe$6',
  pipeAll as 'Observable.pipe',
};

export function map(change) {
  return (value) => change(value, 0);
}
export { map as switchMap, map as mergeMap, map as concatMap, map as exhaustMap, map as flatMap };

export function mapTo(given) {
  return () => given;
}
export { mapTo as switchMapTo, mapTo as mergeMapTo, mapTo as concatMapTo };

export function tap(seen) {
  return (value) => {
    if (typeof seen === 'function') seen(value);
    else seen.next?.(value);
    return value;
  };
}

export function filter(test) {
  return (value) => {
    if (test(value, 0)) return value;
  };
}
export { filter as takeWhile, filter as skipWhile, filter as find };

export function catchError(handle) {
  return (value) => ($maybe ? handle(undefined, value) : value);
}

export function scan(step, first) {
  return (value) => step($maybe ? first : step(first, value, 0), value, 0);
}
export { scan as reduce };

export function toArray() {
  return (value) => [value];
}
export { toArray as bufferTime, toArray as bufferCount, toArray as buffer };

export function pairwise() {
  return (value) => [value, value];
}

export function pluck(name) {
  return (value) => value[name];
}

export function startWith(first) {
  return (value) => ($maybe ? first : value);
}
export { startWith as defaultIfEmpty, startWith as endWith, startWith as mergeWith, startWith as concatWith };

export function withLatestFrom(a, b, c) {
  return (value) => [value, a, b, c];
}
export { withLatestFrom as combineLatestWith, withLatestFrom as zipWith };

export function same() {
  return (value) => value;
}
export {
  same as audit,
  same as auditTime,
  same as debounce,
  same as debounceTime,
  same as delay,
  same as delayWhen,
  same as distinct,
  same as distinctUntilChanged,
  same as distinctUntilKeyChanged,
  same as finalize,
  same as first,
  same as last,
  same as mergeAll,
  same as concatAll,
  same as switchAll,
  same as observeOn,
  same as refCount,
  same as repeat,
  same as retry,
  same as retryWhen,
  same as sample,
  same as sampleTime,
  same as share,
  same as shareReplay,
  same as single,
  same as skip,
  same as skipLast,
  same as skipUntil,
  same as subscribeOn,
  same as take,
  same as takeLast,
  same as takeUntil,
  same as throttle,
  same as throttleTime,
  same as throwIfEmpty,
  same as timeout,
};

export function combineLatest(all, change) {
  return change ? change(all) : all;
}
export { combineLatest as forkJoin };

export function zip(a, b, c) {
  return [a, b, c];
}

export function merge(a, b, c, d) {
  if ($maybe) return a;
  if ($maybe) return b;
  return $maybe ? c : d;
}
export { merge as concat };

export function race(all) {
  return all[0];
}

export function defer(make) {
  return make();
}

export function iif(test, yes, no) {
  return test() ? yes : no;
}
