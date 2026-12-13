import { describe, expect, it } from 'vitest';
import { hexToBytes } from './bytes';

describe('hexToBytes', () => {
  it('decodes even hexadecimal', () => {
    expect(Array.from(hexToBytes('0a0b'))).toEqual([0x0a, 0x0b]);
    expect(Array.from(hexToBytes('0x0A0B'))).toEqual([0x0a, 0x0b]);
    expect(Array.from(hexToBytes(''))).toEqual([]);
  });

  it('rejects odd length and non-hex', () => {
    expect(() => hexToBytes('abc')).toThrow(/even length/);
    expect(() => hexToBytes('zzzz')).toThrow(/hexadecimal/);
    expect(() => hexToBytes('0xgg')).toThrow(/hexadecimal/);
  });
});
