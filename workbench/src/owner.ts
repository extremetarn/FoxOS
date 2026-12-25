import { hosts, issue, revoke } from './auth.ts'
import type { Store } from './store.ts'

export type Api = (route: string, input: Record<string, unknown>) => unknown
export const sizeLimit = 12 * 1024 * 1024
export class Invalid extends Error {}

// Caller must establish the owner boundary first (authenticated loopback or a private child pipe).
export function dispatchOwner(store: Store, api: Api, route: string, arg: Record<string, unknown>) {
  if (route === 'hosts') return hosts(store)
  if (route === 'issue') {
    try {
      return issue(store, arg.name as string, arg.projectIds as string[] | '*')
    } catch {
      throw new Invalid('请检查宿主名和授权范围')
    }
  }
  if (route === 'revoke') return { revoked: revoke(store, String(arg.id)) }
  return api(route, arg)
}
