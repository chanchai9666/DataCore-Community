import { describe, it, expect } from 'vitest';
import { findActiveStatementRange } from './activeStatement';

describe('sqlIntelligence/activeStatement', () => {
  it('returns null for single-statement documents', () => {
    const doc = 'SELECT * FROM users;';
    expect(findActiveStatementRange(doc, 5)).toBeNull();
  });

  it('returns the range of the statement under the cursor in multi-statement scripts', () => {
    const doc = 'SELECT * FROM users;\nSELECT * FROM orders WHERE id = 1;';
    const firstRange = findActiveStatementRange(doc, 3);
    expect(firstRange).toEqual({ from: 0, to: 'SELECT * FROM users'.length });

    const secondStart = doc.indexOf('SELECT * FROM orders');
    const secondRange = findActiveStatementRange(doc, secondStart + 10);
    expect(secondRange).toEqual({ from: secondStart, to: doc.length - 1 });
  });
});
