const assert = require('node:assert/strict');
const test = require('node:test');
const csv = require('csv-parser');
const { Readable } = require('node:stream');
const { normalizeUciOnlineRetailRows, parseInvoiceDate } = require('../utils/uci-online-retail');

// UCI Online Retail sample fields, attributed to Daqing Chen/UCI ML Repository (CC BY 4.0).
// Customer identifiers are intentionally excluded from the fixture and importer.
const rows = [
  {
    InvoiceNo: '536365',
    StockCode: '85123A',
    Description: 'WHITE HANGING HEART T-LIGHT HOLDER',
    Quantity: '6',
    InvoiceDate: '12/1/2010 8:26',
    UnitPrice: '2.55'
  },
  {
    InvoiceNo: '536365',
    StockCode: '85123A',
    Description: 'WHITE HANGING HEART T-LIGHT HOLDER',
    Quantity: '2',
    InvoiceDate: '12/1/2010 8:26',
    UnitPrice: '2.55'
  },
  {
    InvoiceNo: '536365',
    StockCode: '71053',
    Description: 'WHITE METAL LANTERN',
    Quantity: '6',
    InvoiceDate: '12/1/2010 8:26',
    UnitPrice: '3.39'
  },
  {
    InvoiceNo: 'C536379',
    StockCode: '21479',
    Description: 'WHITE SKULL HOT WATER BOTTLE',
    Quantity: '-1',
    InvoiceDate: '12/1/2010 9:41',
    UnitPrice: '2.95'
  },
  {
    InvoiceNo: '536367',
    StockCode: '85123A',
    Description: 'WHITE HANGING HEART T-LIGHT HOLDER',
    Quantity: '1',
    InvoiceDate: '12/1/2010 9:32',
    UnitPrice: 'unknown'
  }
];

test('normalizes public retail rows while preserving source quantities and dates', () => {
  const dataset = normalizeUciOnlineRetailRows(rows);

  assert.equal(dataset.products.length, 2);
  assert.deepEqual(dataset.sales, [
    { invoiceNo: '536365', stockCode: '71053', quantity: 6, saleDate: '2010-12-01 08:26:00' },
    { invoiceNo: '536365', stockCode: '85123A', quantity: 8, saleDate: '2010-12-01 08:26:00' }
  ]);
  assert.equal(dataset.ignoredRows, 1);
  assert.equal(dataset.invalidRows, 1);
  assert.ok(dataset.products.every((product) => !Object.hasOwn(product, 'CustomerID')));
});

test('parses valid UCI dates and rejects impossible or unsupported timestamps', () => {
  assert.equal(parseInvoiceDate('12/1/2010 8:26'), '2010-12-01 08:26:00');
  assert.equal(parseInvoiceDate('2010-12-01 08:26:12'), '2010-12-01 08:26:12');
  assert.equal(parseInvoiceDate('13/40/2010 8:26'), null);
  assert.equal(parseInvoiceDate('not a date'), null);
});

test('reads CSV headers and drops customer fields before building feed rows', async () => {
  const contents = [
    'InvoiceNo,StockCode,Description,Quantity,InvoiceDate,UnitPrice,CustomerID,Country',
    '536365,85123A,WHITE HANGING HEART T-LIGHT HOLDER,6,12/1/2010 8:26,2.55,,United Kingdom'
  ].join('\n');
  const parser = Readable.from([contents]).pipe(csv({
    mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '').trim()
  }));
  const parsedRows = [];
  for await (const row of parser) parsedRows.push(row);

  const dataset = normalizeUciOnlineRetailRows(parsedRows);
  assert.equal(dataset.sales.length, 1);
  assert.equal(dataset.sales[0].quantity, 6);
  assert.ok(!Object.hasOwn(dataset.sales[0], 'CustomerID'));
  assert.ok(!Object.hasOwn(dataset.products[0], 'CustomerID'));
});
