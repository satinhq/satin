import type { GlassRegionRegistry } from '../regionRegistry.ts'
import { topLayerDialogOf } from '../topLayer.ts'
import { orderedTopLayerDialogs } from '../../modal/lifecycle.ts'
import { presentationsAwaitingSource } from '../presentationFrame.ts'
import { backdropExclusions, backdropOwner } from './backdropLayers.ts'

/** A presentation opened from a menu item, while the menu morphs.
 *
 * The presentation is held until its glass can be drawn (holdPresentationForGlass). Its own
 * material samples the page below its dialog, never the dialog's content: in About Music, the
 * sheet's surface samples the Library, and its rows and Done button are DOM content that travels
 * with the sheet. Only glass nested in the presentation (a toolbar in a sheet) or in a dialog above
 * it samples that content.
 *
 * Capturing that content while the menu morphs costs the morph its frames: in a tab-bar app it
 * also installs a new plane set mid-morph, which reinstalls the tab bar and parks every region's
 * submissions until the matching scene arrives. Content no glass samples is therefore left out of
 * the preparation that releases the presentation, and captured by the first preparation after the
 * morph. Nothing draws from the planes that are missing meanwhile; if glass that samples them
 * mounts before then, coverage asks for them at once (ProductionGlassRuntime.uncoveredPlane). */

/** A menu's glass is morphing: opening with its rows on glass, or closing. */
export function menuMorphing(document: Document = globalThis.document) {
  return !!document.querySelector(
    '[data-satin-menu-phase="closing"],[data-satin-menu-phase="open"][data-satin-menu-rows="glass"]',
  )
}

/** A menu is closing: its glass collapses back into its trigger. An open menu can need a capture
 * of its own (coverage of the rows it samples); a closing one samples rows it already has. */
export function menuClosing(document: Document = globalThis.document) {
  return !!document.querySelector('[data-satin-menu-phase="closing"]')
}

/** The top-layer dialogs of presentations held for their first glass whose content has not been
 * captured for this show yet. */
export function dialogsAwaitingSource(document: Document = globalThis.document) {
  const dialogs = new Set<Element>()
  for (const node of presentationsAwaitingSource(document)) {
    if (!node.querySelector('[data-satin-presentation-content]')) continue
    const dialog = topLayerDialogOf(node)
    if (dialog) dialogs.add(dialog)
  }
  return dialogs
}

/** Whether any registered glass samples the content of `dialog`: glass whose backdrop exclusions
 * (backdropLayers.ts) leave the dialog's planes in. A presentation's own material excludes its
 * dialog; nested glass and glass in later dialogs do not. Chrome surfaces exclude every dialog. */
export function glassSamplesDialog(dialog: Element, regions: GlassRegionRegistry | undefined) {
  const owner = backdropOwner(dialog)
  if (!owner) return false
  const dialogs = orderedTopLayerDialogs(dialog.ownerDocument)
  return (regions?.values() ?? []).some(
    entry =>
      entry.element.isConnected &&
      !backdropExclusions(entry.element, !!entry.descriptor.material.treatment, dialogs).includes(
        owner,
      ),
  )
}

/** Whether a presentation waiting for its first capture has content that glass samples. */
export function heldContentSampled(regions: GlassRegionRegistry | undefined) {
  return [...dialogsAwaitingSource()].some(dialog => glassSamplesDialog(dialog, regions))
}

/** The dialogs whose content a preparation leaves out while a menu morphs: presentations waiting
 * for their first capture whose content no glass samples. */
export function deferredHeldContent(regions: GlassRegionRegistry | undefined) {
  if (!menuMorphing()) return new Set<Element>()
  return new Set(
    [...dialogsAwaitingSource()].filter(dialog => !glassSamplesDialog(dialog, regions)),
  )
}
