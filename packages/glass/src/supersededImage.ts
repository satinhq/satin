import './packageIdentity.ts'
/** The element changed source or unmounted before its decode finished: not a failure. */
export class SupersededImage extends Error {
  constructor(source: string) {
    super(`Image capture superseded: ${source}`)
  }
}
