import { randomBytes, createHash, randomUUID } from 'node:crypto'
import type { Store } from './store.ts'

export type Actor = { id: string; name: string; role: 'owner' | 'agent'; projectIds: string[] | '*' }
export const owner: Actor = { id: 'owner', name: '负责人', role: 'owner', projectIds: '*' }
type Grant = Actor & { createdAt: string; revokedAt?: string; digest: string }
const bucket = '_foxos_hosts'
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const publicGrant = ({ digest: _, ...data }: Grant) => data

export function issue(store: Store, name: string, projectIds: Actor['projectIds']) {
  if (typeof name !== 'string' || !name.trim() || name.length > 60 || /[\x00-\x1f]/.test(name))
    throw Error('请填写宿主名称')
  if (
    projectIds !== '*' &&
    (!Array.isArray(projectIds) || !projectIds.every((x) => typeof x === 'string' && x.trim()))
  )
    throw Error('请选择项目范围')
  const token = 'foxos_' + randomBytes(32).toString('base64url')
  const grant: Grant = {
    id: randomUUID(),
    name: name.trim(),
    role: 'agent',
    projectIds,
    digest: digest(token),
    createdAt: new Date().toISOString(),
  }
  store.transact((tx) => tx.put(bucket, grant.digest, grant))
  return { token, host: publicGrant(grant) }
}
export function hosts(store: Store) {
  return store.read((tx) => tx.list<Grant>(bucket).map(publicGrant))
}
export function revoke(store: Store, id: string) {
  return store.transact((tx) => {
    const grant = tx.list<Grant>(bucket).find((x) => x.id === id)
    if (!grant) return false
    if (!grant.revokedAt) tx.put(bucket, grant.digest, { ...grant, revokedAt: new Date().toISOString() })
    return true
  })
}
export function authenticate(store: Store, token: string): Actor | undefined {
  if (typeof token !== 'string' || !/^foxos_[\w-]{43}$/.test(token)) return
  const grant = store.read((tx) => tx.get<Grant>(bucket, digest(token)))
  if (!grant || grant.revokedAt || grant.role !== 'agent') return
  const { id, name, role, projectIds } = grant
  return { id, name, role, projectIds }
}
