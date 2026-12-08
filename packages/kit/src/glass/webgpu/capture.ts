import { configureCaptureArtwork } from '@satinhq/glass/internal'
import '../errors.ts'
import '../../image/resource.ts'
import { ICON_SVG } from '../lens/icons.ts'
import {
  makeReferenceBackgroundCanvas,
  type ReferenceBackgroundMode,
} from '../lens/referenceBackground.ts'
configureCaptureArtwork({
  icon: name => ICON_SVG[name as keyof typeof ICON_SVG],
  background: (mode, ...geometry) =>
    makeReferenceBackgroundCanvas(mode as ReferenceBackgroundMode, ...geometry),
})
export { measureProductionSource } from './measureSource.ts'
export {
  SCRATCH_TILE_TARGET_PIXELS,
  scratchTileHeight,
  sliceCaptureRows,
  rasterProductionSourceTiles,
  type CaptureRows,
  type TiledRasterOptions,
  type TiledRasterResult,
  type webgpu_capture_MeasuredSource as MeasuredSource,
  productionSourceKey,
  productionSourceHeight,
  sameClipChain,
  type PhotoProbe,
  photoProbes,
  photoMissing,
  captureReaders,
  reportUnavailablePhotos,
  rasterNavigationAtlas,
  captureProductionGlyphs,
} from '@satinhq/glass/internal'
