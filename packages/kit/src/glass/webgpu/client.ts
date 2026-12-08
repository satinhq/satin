import '../errors.ts'
import {
  configureClientHost,
} from '@satinhq/glass/internal'
import { readDarkAppearance } from '../../app/appearance.ts'
import { motionPreparationEnabled, recordMotionPreparation } from '../../motionProbe.ts'
import { installGlassErrorAlert } from '../errorAlert.ts'
configureClientHost({
  readDarkAppearance,
  motionPreparationEnabled,
  recordMotionPreparation,
  installGlassErrorAlert,
})
export {
  prepareGlassPresenter,
  WebGPUClient,
} from '@satinhq/glass/internal'
