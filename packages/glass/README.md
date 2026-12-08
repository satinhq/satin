# Satin Glass

The glass renderer and material that [`@satinhq/kit`](https://www.npmjs.com/package/@satinhq/kit) uses for bars, menus, sheets and controls. It draws with WebGPU where the browser supports it and falls back to CSS where it does not.

## Use it through the kit

Installing `@satinhq/kit` installs the matching version of this package. Apps import glass from the kit and do not need to add this package themselves:

```sh
npm create satin@latest
```

The guide is at [satin.build/docs](https://satin.build/docs/), and there is a playground at [satin.build/glass](https://satin.build/glass/).

## Using it on its own

This package is published separately so that the kit can depend on it. Using it without the kit is not documented yet, and its API may change between releases until it is.

`@satinhq/glass/internal` exists for the kit. It is not covered by any compatibility promise: it can change in any release, and each kit version works only with the glass version it pins.

## Versions

`@satinhq/glass` and `@satinhq/kit` are released together under the same version number.

## License

MIT
