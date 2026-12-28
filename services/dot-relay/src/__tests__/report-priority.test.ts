import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { rankDotReports } from '../runtime.js';

const vectors = JSON.parse(readFileSync(new URL('../../../../shared/dot-report-priority-vectors.json', import.meta.url), 'utf8'));
for (const vector of vectors) {
  it('selects the same representative Dot request as Swift: ' + vector.name, () => {
    const candidates = vector.requests.map(({ id, ...row }: {id: string}) => ({ requestId: id, ...row }));
    expect(rankDotReports(candidates, vector.now).map(row => row.requestId)).toEqual(vector.expected);
  });
}
