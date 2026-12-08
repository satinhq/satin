/** Uniform values staged while passes are encoded (Passes.uniform) and written before the
 * submission that reads them: one `writeBuffer` per uniform buffer instead of one per pass. */
type StagedUniforms = { writeUniforms(): void }

const staged = new Set<StagedUniforms>()

export function stageUniforms(owner: StagedUniforms) {
  staged.add(owner)
}

export function unstageUniforms(owner: StagedUniforms) {
  staged.delete(owner)
}

/** Writes every staged uniform value. Runs before each submission (canvasSubmission.ts), so the
 * values reach the queue before the commands that read them. */
export function writePendingUniforms() {
  for (const owner of staged) owner.writeUniforms()
  staged.clear()
}
