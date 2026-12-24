import { describe, expect, it } from 'vitest';
import { evaluate, validateExceptions } from '../python-audit.mjs';

const vuln = { id: 'CVE-2026-137940', aliases: ['GHSA-rr9w-vmjp-9cg9'], fix_versions: [], description: '' };
const report = (vulns: object[] = [vuln], name = 'pillow', version = '13.0.0') => ({
  dependencies: [{ name: 'bleak', version: '3.1.0', vulns: [] }, { name, version, vulns }], fixes: [],
});
const exception = { advisory: 'GHSA-rr9w-vmjp-9cg9', package: 'pillow', version: '13.0.0',
  owner: 'maintainer', reason: 'Unreachable', tracking: 'issue', expires: '2027-01-15' };

describe('Python audit gate', () => {
  it('blocks every finding without an exception, and passes a clean report', () => {
    expect(evaluate(report(), 1, []).blocked).toBe(true);
    expect(evaluate(report([]), 0, [exception]).blocked).toBe(false);
  });

  it('keeps an excepted finding visible and blocks anything else', () => {
    const r = evaluate(report(), 1, [exception]);
    expect(r.blocked).toBe(false);
    expect(r.findings[0].exception).toEqual(exception);
    expect(evaluate(report([vuln], 'pillow', '13.0.1'), 1, [exception]).blocked).toBe(true);
    expect(evaluate(report([vuln], 'other'), 1, [exception]).blocked).toBe(true);
    const second = { ...vuln, id: 'CVE-2026-1', aliases: ['GHSA-aaaa-bbbb-cccc'] };
    expect(evaluate(report([vuln, second]), 1, [exception]).blocked).toBe(true);
  });

  it('expires on the listed date and rejects incomplete or duplicate exceptions', () => {
    const before = new Date('2027-01-14T23:59:59Z');
    expect(validateExceptions([exception], before)).toEqual([exception]);
    expect(() => validateExceptions([exception], new Date('2027-01-15T00:00:00Z'))).toThrow('Expired');
    expect(() => validateExceptions([exception, exception], before)).toThrow('Invalid');
    expect(() => validateExceptions([{ ...exception, tracking: '' }], before)).toThrow('Invalid');
    expect(() => validateExceptions(undefined, before)).toThrow('Invalid');
  });

  it('fails closed when the audit did not run, skipped a package or changed its output', () => {
    expect(() => evaluate(report([]), 1, [exception])).toThrow('does not match');
    expect(() => evaluate(report(), 0, [exception])).toThrow('does not match');
    expect(() => evaluate(report(), 2, [exception])).toThrow('exited with 2');
    expect(() => evaluate({ dependencies: [{ name: 'pillow', skip_reason: 'offline' }] }, 0, [])).toThrow('not audited');
    for (const r of [null, {}, { dependencies: [] }, report([{ id: 'CVE-2026-1' }])]) {
      expect(() => evaluate(r, 1, [exception])).toThrow();
    }
  });
});
