import type { ReactNode, RefObject } from 'react'
import type { GlassRegion } from '../regions.ts'
export type GlassStatus = Readonly<{
  material: 'pending' | 'gpu' | 'css' | 'opaque'
  reason?:
    | 'capability'
    | 'unsupported-paint'
    | 'accessibility'
    | 'runtime-failure'
    | 'author'
    | 'scope'
    | 'hidden'
  element?: Element
  detail?: string
}>
export type GlassProviderProps = {
  children: ReactNode
  scope?: RefObject<HTMLElement | null>
  appearance?: 'system' | 'light' | 'dark'
  mode?: 'auto' | 'strict' | 'css'
  onError?: (error: Error) => void
  onStatusChange?: (status: GlassStatus) => void
}
export type PageEffect = {
  id: string
  element: HTMLElement
  descriptor: Omit<GlassRegion, 'frame' | 'layer'>
  container?: { id: string; element: HTMLElement }
}
