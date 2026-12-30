import { describe, expect, it } from 'vitest';
import { search } from '../search';

const names = (entries: string[], typed: string) => search(entries.map((name) => ({ name })), typed).map(({ name }) => name);

describe('search', () => {
  it('puts the best match first', () => {
    const tables = ['reorders', 'my_orders', 'orders_2025', 'orders'];
    expect(names(tables, 'orders')).toEqual(['orders', 'orders_2025', 'my_orders', 'reorders']);
    expect(names(['reorder order'], 'order')).toEqual(['reorder order']);
  });

  it('needs every word, in any order and case', () => {
    expect(names(['Revenue by region', 'Revenue by month', 'Regions'], 'REGION rev')).toEqual(['Revenue by region']);
    expect(names(['a', 'b'], '  ')).toEqual(['a', 'b']);
  });

  it('prefers names to context', () => {
    const queries = [{ name: 'Monthly', context: 'SELECT region FROM orders' }, { name: 'By region', context: 'SELECT 1' }, { name: 'Other', context: 'SELECT 2' }];
    expect(search(queries, 'region').map(({ name }) => name)).toEqual(['By region', 'Monthly']);
    expect(search(queries, 'monthly orders').map(({ name }) => name)).toEqual(['Monthly']);
  });
});
