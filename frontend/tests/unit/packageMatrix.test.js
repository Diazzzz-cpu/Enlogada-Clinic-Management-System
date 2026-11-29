import { describe, it, expect } from 'vitest';
import { packageMatrix } from '../../src/lib/packageMatrix';

const cbc = { id: 1, name: 'Complete Blood Count (CBC)', price: '180.00', categoryName: 'Laboratory' };
const hiv = { id: 2, name: 'HIV Screening', price: '500.00', categoryName: 'Laboratory' };
const pelvic = { id: 3, name: 'Pelvic Ultrasound', price: '500.00', categoryName: 'Ultrasound' };
const tvs = { id: 4, name: 'Trans-vaginal (TVS)', price: '700.00', categoryName: 'Ultrasound' };
const fbs = { id: 5, name: 'Fasting Blood Sugar (FBS)', price: '190.00', categoryName: 'Laboratory' };

const A = { id: 10, name: 'Package A', price: '1000.00', tests: [cbc, hiv, pelvic] };
const E = { id: 11, name: 'Package E', price: '1880.00', description: '  For expecting mothers. ', tests: [cbc, hiv, pelvic, tvs] };
const C = { id: 12, name: 'Package C', price: '1370.00', tests: [cbc, hiv, pelvic, fbs] };

describe('packageMatrix', () => {
  it('has one row per distinct test, however many packages carry it', () => {
    const { rows } = packageMatrix([A, E, C]);
    expect(rows.map((r) => r.id).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('marks exactly the packages that include each test', () => {
    const { rows } = packageMatrix([A, E, C]);
    const row = (id) => rows.find((r) => r.id === id);
    expect([...row(1).included].sort()).toEqual([10, 11, 12]);
    expect([...row(4).included]).toEqual([11]);
    expect([...row(5).included]).toEqual([12]);
  });

  it('orders by department, then the most shared first, then by name', () => {
    const { rows } = packageMatrix([A, E, C]);
    expect(rows.map((r) => r.name)).toEqual([
      'Complete Blood Count (CBC)', 'HIV Screening', 'Fasting Blood Sugar (FBS)',
      'Pelvic Ultrasound', 'Trans-vaginal (TVS)',
    ]);
  });

  it('states a saving against the tests bought separately, to the centavo', () => {
    const { columns } = packageMatrix([A, E]);
    expect(columns[0]).toMatchObject({ price: 1000, listTotal: 1180, saving: 180 });
    expect(columns[1]).toMatchObject({ price: 1880, listTotal: 1880, saving: null });
  });

  it('never states a saving of nothing or less', () => {
    const dear = { ...A, price: '1500.00' };
    expect(packageMatrix([dear]).columns[0].saving).toBeNull();
  });

  it('keeps a description only when there is one, trimmed', () => {
    const { columns } = packageMatrix([A, E, { ...C, description: '   ' }]);
    expect(columns.map((c) => c.description)).toEqual([null, 'For expecting mothers.', null]);
  });

  it('copes with no packages and with a package that has no tests', () => {
    expect(packageMatrix([])).toEqual({ columns: [], rows: [] });
    const empty = packageMatrix([{ id: 9, name: 'Empty', price: '0', tests: [] }]);
    expect(empty.rows).toEqual([]);
    expect(empty.columns[0].saving).toBeNull();
  });
});
