export const clientHost = {
  readDarkAppearance: (): boolean => false,
  installGlassErrorAlert: (): void => {},
  motionPreparationEnabled: (): boolean => false,
  recordMotionPreparation: (_value: unknown): void => {},
}
export function configureClientHost(host: typeof clientHost) {
  Object.assign(clientHost, host)
}
