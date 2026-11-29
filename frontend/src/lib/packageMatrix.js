import { CATEGORY_ORDER } from './categories';

/**
 * The public Services page's package comparison: one row per test, one column per package.
 * [1.182.0] The five package cards each listed six to eight tests, and nine of the ten tests are in
 * more than one package, so telling two packages apart meant reading two lists line by line.
 *
 * Rows run in department order (CATEGORY_ORDER), then by how many packages carry the test (the
 * shared ones first, so the differences gather at the bottom), then by name. A package's `saving` is
 * what its tests cost bought one at a time less its price, and is null unless it is a real saving:
 * a "save ₱0" badge, or a negative one, advertises the opposite of what it is trying to say.
 *
 * @param {Array<{id:number, name:string, price:string|number, description?:string|null,
 *   tests:Array<{id:number, name:string, price:string|number, categoryName?:string}>}>} packages
 * @returns {{
 *   columns: Array<{id:number, name:string, price:number, listTotal:number, saving:number|null, description:string|null}>,
 *   rows: Array<{id:number, name:string, categoryName:string|null, included:Set<number>}>,
 * }}
 */
export function packageMatrix(packages = []) {
  const columns = packages.map((pkg) => {
    const listTotal = round2((pkg.tests || []).reduce((sum, t) => sum + Number(t.price || 0), 0));
    const price = Number(pkg.price);
    const saving = round2(listTotal - price);
    return {
      id: pkg.id,
      name: pkg.name,
      price,
      listTotal,
      saving: saving > 0 ? saving : null,
      description: String(pkg.description ?? '').trim() || null,
      // [1.183.0] From the server's own reading of its tests.
      sexLimit: pkg.sexLimit || null,
    };
  });

  const byTest = new Map();
  for (const pkg of packages) {
    for (const t of pkg.tests || []) {
      if (!byTest.has(t.id)) {
        byTest.set(t.id, { id: t.id, name: t.name, categoryName: t.categoryName || null, included: new Set() });
      }
      byTest.get(t.id).included.add(pkg.id);
    }
  }

  const departmentRank = (name) => {
    const i = CATEGORY_ORDER.indexOf(name);
    return i === -1 ? CATEGORY_ORDER.length : i;
  };
  const rows = [...byTest.values()].sort((a, b) =>
    departmentRank(a.categoryName) - departmentRank(b.categoryName)
    || b.included.size - a.included.size
    || a.name.localeCompare(b.name));

  return { columns, rows };
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
