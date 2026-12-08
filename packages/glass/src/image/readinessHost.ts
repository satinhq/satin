type ContentReadinessHost = {
  prepareMountedContent: (root: HTMLElement, signal?: AbortSignal) => Promise<void> | undefined
  hasPendingContent: (root: HTMLElement) => boolean
  imageRequiredForReveal: (root: HTMLElement, image: HTMLImageElement) => boolean
}
let host: ContentReadinessHost | undefined
export function configureContentReadiness(value: ContentReadinessHost) {
  host = value
}
function readiness() {
  if (!host) throw new Error('The image host has not supplied content readiness')
  return host
}
export const prepareMountedContent = (root: HTMLElement, signal?: AbortSignal) =>
  readiness().prepareMountedContent(root, signal)
export const hasPendingContent = (root: HTMLElement) => readiness().hasPendingContent(root)
export const imageRequiredForReveal = (root: HTMLElement, image: HTMLImageElement) =>
  readiness().imageRequiredForReveal(root, image)
