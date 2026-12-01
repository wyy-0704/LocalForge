import type { DesktopBridge } from '../../desktop/src/bridge-types'

declare global {
  interface Window {
    localforgeDesktop?: DesktopBridge
  }
}
