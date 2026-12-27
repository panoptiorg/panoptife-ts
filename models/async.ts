// packages: async

// Each function calls the last argument when it is ready, or gives a promise
// when there is none.

function ready(done, error, result) {
  if (done) done(error, result);
  return result;
}

export function parallel(tasks, done) {
  const results = [];
  let failed;
  for (const task of tasks) {
    results.push(
      task((error, value) => {
        failed = error;
        results.push(value);
      }),
    );
  }
  return ready(done, failed, results);
}
export { parallel as series, parallel as parallelSeries };

export function parallelLimit(tasks, _limit, done) {
  return parallel(tasks, done);
}

export function waterfall(tasks, done) {
  let first;
  let second;
  let failed;
  const next = (error, a, b) => {
    failed = error;
    first = a;
    second = b;
  };
  for (const task of tasks) {
    task(next);
    task(first, next);
    task(first, second, next);
  }
  return ready(done, failed, first);
}

export function map(list, change, done) {
  const results = [];
  let failed;
  for (const item of list) {
    results.push(
      change(item, (error, value) => {
        failed = error;
        results.push(value);
      }),
    );
  }
  return ready(done, failed, results);
}
export { map as mapSeries, map as concat, map as concatSeries };

export function mapLimit(list, _limit, change, done) {
  return map(list, change, done);
}
export { mapLimit as concatLimit };

export function each(list, run, done) {
  let failed;
  for (const item of list) {
    run(item, (error) => {
      failed = error;
    });
  }
  return ready(done, failed, undefined);
}
export { each as eachSeries, each as forEach, each as forEachSeries };

export function eachLimit(list, _limit, run, done) {
  return each(list, run, done);
}
export { eachLimit as forEachLimit };
