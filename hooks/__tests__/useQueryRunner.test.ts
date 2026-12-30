import { tableFromArrays } from 'apache-arrow';
import { describe, expect, it } from 'vitest';
import { limitResults, type QueryRun } from '../useQueryRunner';

const run = (id: number, rows: number, status: QueryRun['status'] = 'done'): QueryRun => ({
  id,
  statements: [{ text: 'SELECT 1', from: 0, to: 8 }],
  results: rows > 0 ? [{ table: tableFromArrays({ value: new Float64Array(rows) }), duration: 1, truncated: false }] : [],
  status,
  error: null,
  startedAt: 0,
  duration: 1,
  initialView: 'rows',
});

describe('limitResults', () => {
  it('drops the oldest results first, and never the newest or a running one', () => {
    const runs = {
      oldest: { run: run(1, 1000), previous: null },
      running: { run: run(2, 1000, 'running'), previous: null },
      failed: { run: run(3, 0, 'error'), previous: null },
      older: { run: run(4, 1000), previous: null },
      newest: { run: run(5, 5000), previous: null },
    };
    const kept = (maxBytes: number) => Object.entries(limitResults(runs, maxBytes)).filter(([, tab]) => tab?.run.status !== 'dropped').map(([id]) => id).sort();

    expect(kept(1_000_000)).toEqual(Object.keys(runs).sort());
    expect(kept(50_000)).toEqual(['failed', 'newest', 'older', 'running']);
    expect(kept(1)).toEqual(['failed', 'newest', 'running']);
    expect(limitResults(runs, 1).oldest?.run.results).toEqual([]);
  });
});
