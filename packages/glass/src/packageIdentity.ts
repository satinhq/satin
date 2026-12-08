// A second package instance must fail before it can create incompatible values or policy.
const identityKey = Symbol.for('@satinhq/glass/identity/v1')
const version = 'source'
const identity = { version, source: import.meta.url }
const registry = globalThis as typeof globalThis & {
  [identityKey]?: typeof identity
}
const previous = registry[identityKey]
if (previous && previous !== identity) {
  throw new Error(
    `Duplicate @satinhq/glass: ${previous.version} at ${previous.source}; ` +
      `${version} at ${identity.source}. Install one exact version and deduplicate the package.`,
  )
}
registry[identityKey] = identity
