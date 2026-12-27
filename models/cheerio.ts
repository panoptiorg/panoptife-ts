// packages: cheerio

/** The loaded document, and each part of it, is the text that it was made of. */
export class CheerioAPI {
  $call(selector) {
    return typeof selector === 'string' ? this : selector;
  }
}
