import { describe, it, expect } from 'vitest';
import { escapeCsvCell, neutralizeCsvFormula } from './csvFormula';

describe('neutralizeCsvFormula', () => {
  it('prefixes dangerous formula triggers with a single quote', () => {
    expect(neutralizeCsvFormula('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(neutralizeCsvFormula("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvFormula('-2+3+cmd')).toBe("'-2+3+cmd");
    expect(neutralizeCsvFormula('@SUM(1+1)')).toBe("'@SUM(1+1)");
    expect(neutralizeCsvFormula('\t=1+1')).toBe("'\t=1+1");
    expect(neutralizeCsvFormula('\r=1+1')).toBe("'\r=1+1");
  });

  it('prefixes formula triggers preceded by leading whitespace', () => {
    expect(neutralizeCsvFormula('  =1+1')).toBe("'  =1+1");
    expect(neutralizeCsvFormula('\n+1+1')).toBe("'\n+1+1");
    expect(neutralizeCsvFormula('  -cmd')).toBe("'  -cmd");
    expect(neutralizeCsvFormula('  @SUM(1)')).toBe("'  @SUM(1)");
  });

  it('leaves safe strings and empty strings unchanged', () => {
    expect(neutralizeCsvFormula('')).toBe('');
    expect(neutralizeCsvFormula('Alice')).toBe('Alice');
    expect(neutralizeCsvFormula('12345')).toBe('12345');
    expect(neutralizeCsvFormula('SELECT * FROM users')).toBe('SELECT * FROM users');
  });
});

describe('escapeCsvCell', () => {
  it('quotes all values by default and neutralizes formulas', () => {
    expect(escapeCsvCell(null)).toBe('""');
    expect(escapeCsvCell(undefined)).toBe('""');
    expect(escapeCsvCell('hello')).toBe('"hello"');
    expect(escapeCsvCell(-42)).toBe('"-42"');
    expect(escapeCsvCell('=1+1')).toBe('"\'=1+1"');
    expect(escapeCsvCell('a"b')).toBe('"a""b"');
  });

  it('quotes only when needed when quoteAll is false', () => {
    expect(escapeCsvCell('hello', false)).toBe('hello');
    expect(escapeCsvCell('a,b', false)).toBe('"a,b"');
    expect(escapeCsvCell('=cmd', false)).toBe("'=cmd");
  });
});
