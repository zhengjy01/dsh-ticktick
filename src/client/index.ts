/**
 * dsh-ticktick — browser half. Registers the TickTick settings panel into
 * the web settings page (settings.section entry). The panel configures the
 * open-platform credentials, drives the OAuth authorize flow, and offers a
 * quick-add box plus the current incomplete tasks. Failure policy:
 * registration problems are logged, never thrown — the web shell fails the
 * whole boot when a plugin apply throws, and an external plugin must not
 * take the GUI down.
 */
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section'
// entry) and the client runtime Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { TickTickSettingsPanel } from './TickTickSettingsPanel.tsx'

/** Required services. */
export const inject = ['slots']

/**
 * Register the TickTick settings page.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  try {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'ticktick',
      order: 310,
      label: () => 'TickTick',
    }, TickTickSettingsPanel))
  } catch (error) {
    console.warn('[dsh-ticktick] settings panel registration failed:', error)
  }
}
