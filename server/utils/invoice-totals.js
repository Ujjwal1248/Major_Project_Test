const toCents = (amount) => Math.round((amount + Number.EPSILON) * 100);
const fromCents = (amount) => amount / 100;

const invalidInvoice = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

const calculateInvoiceTotals = (items, taxPercentage = 18, discountAmount = 0, discountPercentage = 0) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw invalidInvoice('Invoice must contain at least one item');
  }

  const taxRate = Number(taxPercentage);
  const discountValue = Number(discountAmount);
  const discountRate = Number(discountPercentage);

  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
    throw invalidInvoice('Tax percentage must be between 0 and 100');
  }
  if (!Number.isFinite(discountValue) || discountValue < 0) {
    throw invalidInvoice('Discount amount must be non-negative');
  }
  if (!Number.isFinite(discountRate) || discountRate < 0 || discountRate > 100) {
    throw invalidInvoice('Discount percentage must be between 0 and 100');
  }

  const lines = items.map((item) => {
    const productId = Number(item.productId);
    const quantity = Number(item.quantity);
    const rate = Number(item.rate);
    if (!Number.isInteger(productId) || productId <= 0 ||
      !Number.isInteger(quantity) || quantity <= 0 || !Number.isFinite(rate) || rate < 0) {
      throw invalidInvoice(`Invalid invoice item for product ${item.productId}`);
    }

    return {
      ...item,
      productId,
      quantity,
      rate,
      baseCents: toCents(quantity * rate),
      discountCents: 0
    };
  });

  const subtotalCents = lines.reduce((sum, item) => sum + item.baseCents, 0);
  const requestedDiscountCents = discountValue > 0
    ? toCents(discountValue)
    : Math.round(subtotalCents * discountRate / 100);

  if (requestedDiscountCents > subtotalCents) {
    throw invalidInvoice('Discount cannot exceed the invoice subtotal');
  }

  if (subtotalCents > 0 && requestedDiscountCents > 0) {
    let remainingDiscount = requestedDiscountCents;
    const allocations = lines.map((item, index) => {
      const exactShare = requestedDiscountCents * item.baseCents / subtotalCents;
      const allocated = Math.floor(exactShare);
      remainingDiscount -= allocated;
      return { index, allocated, remainder: exactShare - allocated };
    });

    allocations
      .sort((a, b) => b.remainder - a.remainder)
      .forEach(({ index }) => {
        if (remainingDiscount > 0 && lines[index].discountCents < lines[index].baseCents) {
          lines[index].discountCents += 1;
          remainingDiscount -= 1;
        }
      });

    allocations.forEach(({ index, allocated }) => {
      lines[index].discountCents += allocated;
    });
  }

  const processedItems = lines.map((item) => {
    const taxableCents = item.baseCents - item.discountCents;
    const gstCents = Math.round(taxableCents * taxRate / 100);
    return {
      productId: item.productId,
      quantity: item.quantity,
      rate: item.rate,
      gstPercentage: taxRate,
      discountAmount: fromCents(item.discountCents),
      gstAmount: fromCents(gstCents),
      lineTotal: fromCents(taxableCents + gstCents)
    };
  });

  const taxCents = processedItems.reduce((sum, item) => sum + toCents(item.gstAmount), 0);
  const discountCents = processedItems.reduce((sum, item) => sum + toCents(item.discountAmount), 0);
  const totalCents = processedItems.reduce((sum, item) => sum + toCents(item.lineTotal), 0);

  return {
    subtotal: fromCents(subtotalCents),
    discount: fromCents(discountCents),
    discountPercentage: discountRate,
    tax: fromCents(taxCents),
    total: fromCents(totalCents),
    items: processedItems
  };
};

module.exports = { calculateInvoiceTotals };
