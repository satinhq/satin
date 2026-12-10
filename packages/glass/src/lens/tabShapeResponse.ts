// reference fit candidate from the recorded fast/slow arrival controls. Native travel
// flattens the lens; braking briefly contracts its width and raises its height.
// These are coarse visual-fit parameters, not a material UIKit physical model.
export type TabShapeParameters = Readonly<{
  threshold: number
  range: number
  stretchGain: number
  brakeGain: number
  /** Time constant (s) of the speed the shape responds to. */
  attackSeconds?: number
  /** Time constant (s) of the strain following its target. */
  strainSeconds?: number
  /** When set, the flattening fades while speed stays constant (time constant in seconds), and
   * the same lag raises the lens when it slows down. */
  adaptSeconds?: number
  /** Only flatten: slowing down never makes the lens taller than its held height. */
  flattenOnly?: boolean
}>
const DEFAULT_SHAPE: TabShapeParameters = Object.freeze({
  threshold: 300,
  range: 1000,
  stretchGain: 15,
  brakeGain: 12,
})
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
export class TabShapeResponse {
  private speed = 0
  private adapted = 0
  private brake = 0
  private strain = 0
  reset() {
    this.speed = 0
    this.adapted = 0
    this.brake = 0
    this.strain = 0
  }
  sample(velocity: number, dt: number, parameters: TabShapeParameters = DEFAULT_SHAPE) {
    if (dt <= 0) return this.strain
    // Long suspension gaps settle instead of injecting a large simulated step.
    if (dt > 0.1) {
      this.reset()
      return 0
    }
    const excitation = clamp01((Math.abs(velocity) - parameters.threshold) / parameters.range)
    const previousSpeed = this.speed
    const attack = parameters.attackSeconds ?? 0.035
    this.speed += (excitation - this.speed) * (1 - Math.exp(-dt / attack))
    this.brake = Math.min(
      1,
      this.brake * Math.exp(-dt / 0.16) + Math.max(0, previousSpeed - this.speed) * 2,
    )
    const adapt = parameters.adaptSeconds
    if (adapt) this.adapted += (this.speed - this.adapted) * (1 - Math.exp(-dt / adapt))
    const response =
      parameters.stretchGain * (this.speed - (adapt ? this.adapted : 0)) -
      parameters.brakeGain * this.brake
    const target = parameters.flattenOnly ? Math.max(0, response) : response
    this.strain +=
      (target - this.strain) * (1 - Math.exp(-dt / (parameters.strainSeconds ?? 0.035)))
    return this.strain
  }
}
