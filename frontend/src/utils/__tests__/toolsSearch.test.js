import { describe, it, expect } from 'vitest'
import { searchTools, TOOLS } from '../tools.js'

describe('searchTools', () => {
  it('ranks Protect PDF first for "lock", "lock pdf", and "secure"', () => {
    expect(searchTools('lock')[0]?.id).toBe('protect')
    expect(searchTools('lock pdf')[0]?.id).toBe('protect')
    expect(searchTools('secure')[0]?.id).toBe('protect')
  })

  it('ranks Unlock PDF first for "unlock"', () => {
    expect(searchTools('unlock')[0]?.id).toBe('unlock')
  })

  it('suggests nearest tool on minor typos and extra words', () => {
    expect(searchTools('lok')[0]?.id).toBe('protect')
    expect(searchTools('lock pdf tool')[0]?.id).toBe('protect')
  })

  it('returns all tools for empty query', () => {
    expect(searchTools('')).toEqual(TOOLS)
    expect(searchTools('   ')).toEqual(TOOLS)
  })
})
