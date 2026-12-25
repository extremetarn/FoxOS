import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fixture, proofInput, seed } from './service-fixture.ts'

test('an attachment is checked before it is stored, and identical content is kept once per project', (t) => {
  const f = fixture(t)
  const s = seed(f)
  const digest = createHash('sha256').update('foxos').digest('hex')
  const plain = f.attach(f.agent, proofInput())
  assert.deepEqual([plain.attachmentId, plain.sha256, plain.size, plain.name, plain.duplicate], ['A-' + digest.slice(0, 16), digest, 5, 'note.txt', false])

  // 标准编码允许夹带换行；内容相同只存一份。
  const wrapped = f.attach(f.agent, proofInput({ requestId: 'wrapped', name: '说明.txt', contentBase64: 'Zm94\nb3M=\n' }))
  assert.deepEqual([wrapped.attachmentId, wrapped.duplicate, wrapped.name], [plain.attachmentId, true, 'note.txt'])
  assert.deepEqual([f.read(f.agent, { type: 'attachment' }).total, f.read(f.agent, { type: 'event' }).items.length], [1, 6])

  // 编码不对、摘要不符都不入库。这类拒绝不入账，修正后沿用原请求编号。
  const wrong = (contentBase64: string) => {
    const err = f.fails(f.agent, 'attach', proofInput({ requestId: 'retry', contentBase64 }))
    assert.deepEqual([err.code, err.fields, err.retryable], ['BAD_ENCODING', ['contentBase64'], true])
    assert.equal(err.toJSON().state, '未写入')
  }
  wrong('data:text/plain;base64,Zm94b3M=')
  wrong('Zm94b3M')
  wrong('Zm94b3M_')
  wrong('Zm94b3M====')
  wrong('Zh==')
  const mismatch = f.fails(f.agent, 'attach', proofInput({ requestId: 'retry', sha256: '0'.repeat(64) }))
  assert.deepEqual([mismatch.code, mismatch.fields, mismatch.retryable], ['CHECKSUM_MISMATCH', ['sha256'], true])
  assert.equal(f.result(f.agent, 'retry').status, 'not_written')
  const corrected = f.attach(f.agent, proofInput({ requestId: 'retry', sha256: digest.toUpperCase() }))
  assert.deepEqual([corrected.duplicate, corrected.attachmentId], [true, plain.attachmentId])
  assert.equal(f.result(f.agent, 'retry').status, 'done')

  assert.deepEqual(f.fails(f.agent, 'attach', proofInput({ requestId: 'empty', contentBase64: ' \n ' })).fields, ['contentBase64'])
  assert.deepEqual(f.fails(f.agent, 'attach', proofInput({ requestId: 'unnamed', name: ' ' })).fields, ['name'])
  assert.equal(f.read(f.agent, { type: 'attachment' }).total, 1)

  // 同一内容在另一个项目里各存一份，证据编号只在所属项目内有效。
  const other = f.register(f.agent, { type: 'project', requestId: 'p2', key: 'other', title: '另一个项目' })
  const elsewhere = f.attach(f.agent, proofInput({ requestId: 'elsewhere', projectId: other.id }))
  assert.deepEqual([elsewhere.duplicate, elsewhere.attachmentId, elsewhere.sha256], [false, plain.attachmentId, digest])
  assert.deepEqual(
    f.db.read((tx) => [tx.getBlob(s.p.id, digest)?.byteLength, tx.getBlob(other.id, digest)?.byteLength]),
    [5, 5],
  )
  assert.deepEqual([f.read(f.agent, { projectId: other.id, id: plain.attachmentId }).items.length, f.read(f.agent, { projectId: other.id, type: 'attachment' }).total], [1, 1])
})
