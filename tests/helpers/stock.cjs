// What the stock tests share.
const assert = require('node:assert/strict');

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };

function stockHelpers(app) {
  const sql = (query) => app.db.getDatabase().prepare(query);
  const quantityOf = (id) => sql('SELECT stock_quantity AS n FROM products WHERE id = ?').get(id).n;
  const movesOf = (id) => sql('SELECT * FROM stock_moves WHERE product_id = ? ORDER BY id').all(id);
  /** The rows of every product add up to its quantity, and the last one says so. */
  const balanced = () => {
    for (const { id, name, quantity } of sql('SELECT id, name, COALESCE(stock_quantity, 0) AS quantity FROM products').all()) {
      const rows = movesOf(id);
      const sum = rows.reduce((total, row) => total + row.quantity, 0);
      assert.equal(Math.round(sum * 1000), Math.round(quantity * 1000), `rows of ${name}`);
      if (rows.length) assert.equal(rows.at(-1).balance, quantity, `balance of ${name}`);
    }
  };
  let made = 0;
  const product = async (values = {}) => ok(await app.call('POST', '/products', {
    name: `Bottle ${++made}`, price: 100, kind: 'retail', track_inventory: true, stock_quantity: 10, ...values,
  })).product;
  return { sql, quantityOf, movesOf, balanced, product };
}

module.exports = { ok, stockHelpers };
