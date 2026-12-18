import { describe, expect, it } from 'vitest'
import { parseBigIntAsNumber, createDedicatedClient } from '../src/db/index.js'

describe('parseBigIntAsNumber (issue #724)', () => {
  it('parses a text-format decimal string', () => {
    expect(parseBigIntAsNumber('123')).toBe(123)
    expect(parseBigIntAsNumber('0')).toBe(0)
  })

  it('throws on Buffer-shaped binary input instead of silently returning a wrong number', () => {
    // int8 42 in binary; Number.parseInt(buffer, 10) would coerce via
    // Buffer#toString() and return a plausible-looking wrong number.
    const binaryValue = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x2a])
    expect(() => parseBigIntAsNumber(binaryValue as unknown as string)).toThrow(TypeError)
  })

  it('throws on other non-string input', () => {
    expect(() => parseBigIntAsNumber(undefined as unknown as string)).toThrow(TypeError)
    expect(() => parseBigIntAsNumber(42 as unknown as string)).toThrow(TypeError)
  })
})

describe('createDedicatedClient application_name (issue #723)', () => {
  const applicationNameOf = (client: { connectionParameters?: { application_name?: string } }): string | undefined =>
    client.connectionParameters?.application_name

  it("defaults to the '-listener' suffix", () => {
    const client = createDedicatedClient()
    expect(applicationNameOf(client)).toMatch(/-listener$/)
  })

  it("accepts a distinct '-maintenance' suffix for the maintenance connection", () => {
    const client = createDedicatedClient('-maintenance')
    expect(applicationNameOf(client)).toMatch(/-maintenance$/)
    expect(applicationNameOf(client)).not.toMatch(/-listener$/)
  })
})
