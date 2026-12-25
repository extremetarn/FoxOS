import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error Frontend utility is a JavaScript module.
import { layers } from '../web/model.mjs'

test('Kahn layers preserve parallel work, report blocked nodes and reject missing dependencies', () => {
  const nodes = ['A', 'B', 'C', 'D'].map((id) => ({ id }))
  const edges = [
    ['A', 'B'],
    ['A', 'C'],
    ['B', 'D'],
    ['C', 'D'],
  ]
  assert.deepEqual(layers(nodes, edges), {
    cols: [[nodes[0]], [nodes[1], nodes[2]], [nodes[3]]],
    blocked: [],
  })
  assert.deepEqual(layers(nodes, [...edges, ['D', 'B']]).blocked, ['B', 'D'])
  assert.throws(() => layers(nodes, [['A', 'E']]), /不存在/)
})
