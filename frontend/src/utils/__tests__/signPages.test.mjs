import { test } from 'vitest'
import assert from 'node:assert/strict'
import { resolveSignPages } from '../editClient.js'

test('resolveSignPages handles first, last, all, custom ranges, explicit page, and empty PDF', () => {
  assert.deepEqual(resolveSignPages('first', 3, 5), [0])
  assert.deepEqual(resolveSignPages('last', 1, 5), [4])
  assert.deepEqual(resolveSignPages('all', 1, 3), [0, 1, 2])
  assert.deepEqual(resolveSignPages('2, 4-5', 1, 5), [1, 3, 4])
  assert.deepEqual(resolveSignPages('5', 1, 2), [])
  assert.deepEqual(resolveSignPages('page', 2, 5), [1])
  assert.deepEqual(resolveSignPages('page', 99, 5), [4])
  assert.deepEqual(resolveSignPages(undefined, 0, 5), [0])
  assert.deepEqual(resolveSignPages('last', 1, 0), [])
})
