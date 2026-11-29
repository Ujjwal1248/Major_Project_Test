const parseInvoiceDate = (value) => {
  const input = String(value || '').trim();
  const match = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const isoMatch = input.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  const parts = match
    ? [Number(match[3]), Number(match[1]), Number(match[2]), Number(match[4]), Number(match[5]), Number(match[6] || 0)]
    : isoMatch
      ? [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]), Number(isoMatch[4]), Number(isoMatch[5]), Number(isoMatch[6] || 0)]
      : null;
  if (!parts) return null;

  const [year, month, day, hour, minute, second] = parts;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
      || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} `
    + `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
};

const createUciOnlineRetailAccumulator = () => {
  const products = new Map();
  const sales = new Map();
  let ignoredRows = 0;
  let invalidRows = 0;

  const addRow = (row) => {
    const invoiceNo = String(row.InvoiceNo || '').trim();
    const stockCode = String(row.StockCode || '').trim();
    const description = String(row.Description || '').trim();
    const quantity = Number(row.Quantity);
    const unitPrice = Number(row.UnitPrice);
    const saleDate = parseInvoiceDate(row.InvoiceDate);

    if (/^C/i.test(invoiceNo) || quantity <= 0) {
      ignoredRows += 1;
      return;
    }
    if (!invoiceNo || !stockCode || !description || !Number.isSafeInteger(quantity)
        || !Number.isFinite(unitPrice) || unitPrice <= 0 || !saleDate) {
      invalidRows += 1;
      return;
    }

    const existingProduct = products.get(stockCode);
    if (!existingProduct || saleDate > existingProduct.lastSoldAt) {
      products.set(stockCode, {
        stockCode,
        name: description.slice(0, 255),
        lastSoldAt: saleDate
      });
    }

    const saleKey = `${invoiceNo}\u0000${stockCode}`;
    const existingSale = sales.get(saleKey);
    if (existingSale) {
      existingSale.quantity += quantity;
      if (saleDate < existingSale.saleDate) existingSale.saleDate = saleDate;
    } else {
      sales.set(saleKey, { invoiceNo, stockCode, quantity, saleDate });
    }
  };

  const result = () => ({
    products: [...products.values()].sort((left, right) => left.stockCode.localeCompare(right.stockCode)),
    sales: [...sales.values()].sort((left, right) => left.saleDate.localeCompare(right.saleDate)
      || left.invoiceNo.localeCompare(right.invoiceNo)
      || left.stockCode.localeCompare(right.stockCode)),
    ignoredRows,
    invalidRows
  });

  return { addRow, result };
};

const normalizeUciOnlineRetailRows = (rows) => {
  const accumulator = createUciOnlineRetailAccumulator();
  for (const row of rows) accumulator.addRow(row);
  return accumulator.result();
};

module.exports = {
  createUciOnlineRetailAccumulator,
  normalizeUciOnlineRetailRows,
  parseInvoiceDate
};
