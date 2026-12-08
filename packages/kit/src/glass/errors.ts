import {
  configureGlassErrorPolicy,
} from '@satinhq/glass/internal'
import { automaticGlassFallbackAllowed, strictGlassRequested } from './failurePolicy.ts'
import { recordGraphicsEvent } from '../graphicsProbe.ts'
import { showDevelopmentFallbackNotice } from './developmentNotice.ts'
configureGlassErrorPolicy({
  strict: strictGlassRequested,
  automaticFallback: automaticGlassFallbackAllowed,
  development: () => import.meta.env.DEV === true,
  testing: () => import.meta.env.MODE === 'test',
  record: error => recordGraphicsEvent('glass-error', { ...error }),
  notice: showDevelopmentFallbackNotice,
})
export {
  type GlassErrorPolicy,
  configureGlassErrorPolicy,
  type GlassErrorCode,
  type GlassError,
  subscribeGlassFallback,
  setGlassAdapterRecovery,
  glassFallbackRequired,
  reportGlassError,
  subscribeGlassErrors,
  getGlassErrors,
  completeGlassFallbackRecovery,
  watchGlassTransportRecovery,
} from '@satinhq/glass/internal'
