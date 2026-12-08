import { configureContentReadiness } from '@satinhq/glass/internal'
import {
  prepareMountedContent,
  hasPendingContent,
  imageRequiredForReveal,
} from './contentReadiness.ts'
configureContentReadiness({ prepareMountedContent, hasPendingContent, imageRequiredForReveal })
export {
  image_resource_SupersededImage as SupersededImage,
  emptyImageSource,
  type ImageRequest,
  imageRequestKey,
  absoluteImageSource,
  peekDecodedImage,
  imageDecodeFailed,
  retryFailedImage,
  decodedImage,
  retainDecodedImage,
  type ImageCapture,
  imageCapture,
  settleContentImage,
  paintedImage,
  imageCaptureRevision,
  registerImageCapture,
  DESTINATION_IMAGE_BUDGET_MS,
  prepareDestinationImages,
  hasDestinationImages,
  subscribeImageViewport,
  imageViewport,
} from '@satinhq/glass/internal'
