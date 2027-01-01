// Voucher and balance slips, what receipts and credit notes say about prepaid money, and the allergy on the service slip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

/** What a WebUSB printer is handed back, as rows of text. */
function rows(body) {
  const data = Buffer.from(body.bytes);
  const out = [];
  let row = '';
  for (let i = 0; i < data.length; i++) {
    const [b, c] = [data[i], data[i + 1]];
    if (b === 0x1b) i += c === 0x40 ? 1 : c === 0x70 ? 4 : 2;
    else if (b === 0x1d) i += 2;
    else if (b === 0x0a) { out.push(row); row = ''; } else row += String.fromCharCode(b);
  }
  return out;
}

const addPrinter = (s, paper_width) => s.call('POST', '/printers', { name: `USB ${paper_width}`, connection_type: 'webusb', paper_width, is_default: true });

test('voucher slip at 58 and 80 mm, and what is shared', async (t) => {
  const s = await salon();
  t.after(() => s.close());
  const buyer = await s.client('Meera');
  const voucher = await s.sellVoucher(2000, buyer);

  for (const [width, columns] of [['58mm', 32], ['80mm', 48]]) {
    await addPrinter(s, width);
    const printed = rows(await s.call('POST', `/prepaid/${voucher.id}/print`, {}));
    const text = printed.join('\n');
    assert.ok(text.includes(voucher.code), text);
    assert.match(text, /Gift voucher/);
    assert.match(text, /2,000/);
    assert.match(text, /Not exchangeable for cash/);
    assert.doesNotMatch(text, /COPY|Balance/i);
    assert.ok(printed.every((row) => row.length <= columns), text);
  }

  const shared = await s.call('GET', `/prepaid/${voucher.id}/share`);
  assert.ok(shared.text.includes(voucher.code), shared.text);
  assert.ok(shared.phone);
});

test('receipt and credit note lines for cover and voucher; a used voucher prints as a copy', async (t) => {
  const s = await salon();
  t.after(() => s.close());
  await addPrinter(s, '80mm');
  const facial = await s.service();
  const client = await s.client();
  const plan = await s.plan({ groups: [{ service_ids: [facial.id], sessions: 5 }] });
  const held = await s.sellPlan(plan, client);
  const voucher = await s.sellVoucher(3000, client);

  const covered = await s.sale([s.use(facial, held)], client);
  const receipt = rows(await s.call('POST', '/printers/print-bill', { billId: covered.bill.id })).join('\n');
  assert.match(receipt, /From package/);
  assert.doesNotMatch(receipt, /prepaid_/);

  const paid = await s.sale([{ product_id: facial.id, quantity: 1 }], client, { method: 'prepaid_voucher', code: voucher.code });
  const bill = rows(await s.call('POST', '/printers/print-bill', { billId: paid.bill.id })).join('\n');
  const last4 = voucher.code.slice(-4);
  assert.match(bill, new RegExp(`Gift voucher \\.\\.\\.${last4}`));
  assert.match(bill, new RegExp(`Left on \\.\\.\\.${last4}`));
  assert.ok(!bill.includes(voucher.code), 'the whole code is never on a receipt');

  const { refund } = await s.call('POST', '/refunds', {
    client_request_id: s.requestId(), bill_id: paid.bill.id, reason: 'not_satisfied',
    lines: [{ order_item_id: paid.items[0].id, quantity: 0, amount: 1000 }], back: [{ method: 'prepaid_voucher', amount: 1000 }],
  });
  const note = rows(await s.call('POST', `/refunds/${refund.id}/print`, {})).join('\n');
  assert.match(note, new RegExp(`Left on \\.\\.\\.${last4}`));
  assert.ok(!note.includes(voucher.code) && !note.includes('prepaid_'), note);

  await s.sale([{ product_id: facial.id, quantity: 1 }], client, { method: 'prepaid_voucher', code: voucher.code });
  const slip = rows(await s.call('POST', `/prepaid/${voucher.id}/print`, {})).join('\n');
  assert.match(slip, /copy/i);
  assert.match(slip, /Balance|Left: /);

  const balance = rows(await s.call('POST', `/prepaid/${held.id}/print`, {})).join('\n');
  assert.match(balance, /4 of 5 left/);
});

test('the allergy is on the service slip, not on the receipt', async (t) => {
  const s = await salon();
  t.after(() => s.close());
  await addPrinter(s, '58mm');
  for (let day = 0; day < 7; day++) {
    s.sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  }
  const { staff } = await s.call('POST', '/staff', { name: 'Mina', email: 'mina@example.com', password: 'mina-pass', role: 'stylist' });
  const facial = await s.service();
  const client = await s.client();
  await s.call('PUT', `/clients/${client}/health`, { consent: true, allergies: 'PPD' });
  const { appointment } = await s.call('POST', '/appointments/walk-in', {
    client_request_id: s.requestId(), customer_id: client, lines: [{ service_id: facial.id, staff_id: staff.id }],
  });
  const slip = rows(await s.call('POST', `/print/service-slip/${appointment.id}`, {})).join('\n');
  assert.match(slip, /ALLERGY: PPD/);

  const sold = await s.sale([{ product_id: facial.id, quantity: 1 }], client);
  assert.doesNotMatch(rows(await s.call('POST', '/printers/print-bill', { billId: sold.bill.id })).join('\n'), /PPD/);
});
