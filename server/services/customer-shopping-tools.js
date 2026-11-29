const crypto = require('crypto');
const pool = require('../db/db');
const { calculateInvoiceTotals } = require('../utils/invoice-totals');

const MAX_RESULTS = 8;
const MAX_CART_ITEMS = 100;
const MAX_QUANTITY = 2147483647;
const MAX_ORDER_TOTAL = 9999999999.99;
const CONTEXT_TTL_MS = 30 * 60 * 1000;

const shoppingToolDefinitions = [
  {
    name: 'search_products',
    description: 'Search and recommend matching products from the actual active, in-stock catalog. Use product needs as query; extract category, brand, and price limits as separate filters. Products returned here can be added to the cart.',
    parameters: {
      properties: {
        query: { type: 'string', description: 'Product name, feature, or intended-use keywords.' },
        category: { type: 'string', description: 'Optional product category filter.' },
        brand: { type: 'string', description: 'Optional brand filter.' },
        min_price: { type: 'number', description: 'Optional minimum selling price in INR.' },
        max_price: { type: 'number', description: 'Optional maximum selling price in INR.' },
        sort_by: { type: 'string', enum: ['match', 'cheapest', 'most_expensive'] },
        limit: { type: 'integer', description: 'Maximum results, from 1 to 8.' }
      },
      required: []
    }
  },
  {
    name: 'add_to_cart',
    description: 'Add a product from current or previously verified product results to the customer cart. Default quantity is one. Never call unless the customer explicitly asks to add a product.',
    parameters: {
      properties: {
        product_id: { type: 'integer', description: 'Exact ID from verified product results or signed prior product context.' },
        quantity: { type: 'integer', description: 'Positive quantity; defaults to 1.' }
      },
      required: ['product_id']
    }
  },
  {
    name: 'update_cart_quantity',
    description: 'Change the quantity of a product already in the customer cart. Use when the customer explicitly asks to change a quantity.',
    parameters: {
      properties: {
        product_id: { type: 'integer', description: 'Exact product ID from the current cart.' },
        quantity: { type: 'integer', description: 'New positive quantity.' }
      },
      required: ['product_id', 'quantity']
    }
  },
  {
    name: 'remove_from_cart',
    description: 'Remove a product from the customer cart when explicitly requested.',
    parameters: {
      properties: {
        product_id: { type: 'integer', description: 'Exact product ID from the current cart.' }
      },
      required: ['product_id']
    }
  },
  {
    name: 'get_cart',
    description: 'Read the customer cart, refresh current product prices and stock, and calculate the current total.',
    parameters: { properties: {}, required: [] }
  }
];

const toolDefinitionsForCustomer = () => shoppingToolDefinitions;

const createError = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const assertOnlyKeys = (args, allowedKeys) => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw createError('Shopping tool arguments must be an object.');
  }
  if (Object.keys(args).some((key) => !allowedKeys.includes(key))) {
    throw createError('Shopping tool arguments contain unsupported fields.');
  }
};

const validateSearchArgs = (args) => {
  assertOnlyKeys(args, ['query', 'category', 'brand', 'min_price', 'max_price', 'sort_by', 'limit']);
  for (const key of ['query', 'category', 'brand']) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || args[key].trim().length > 160)) {
      throw createError(`${key} must be a text value of 160 characters or fewer.`);
    }
  }
  for (const key of ['min_price', 'max_price']) {
    if (args[key] !== undefined && (
      typeof args[key] !== 'number'
      || !Number.isFinite(args[key])
      || args[key] < 0
      || args[key] > 99999999
    )) {
      throw createError(`${key} must be a valid non-negative INR amount.`);
    }
  }
  if (args.min_price !== undefined && args.max_price !== undefined && args.min_price > args.max_price) {
    throw createError('The minimum price cannot exceed the maximum price.');
  }
  if (args.sort_by !== undefined && !['match', 'cheapest', 'most_expensive'].includes(args.sort_by)) {
    throw createError('Unsupported product sort order.');
  }
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_RESULTS)) {
    throw createError(`limit must be an integer from 1 to ${MAX_RESULTS}.`);
  }
};

const validateProductId = (id) => {
  if (!Number.isSafeInteger(id) || id <= 0) throw createError('A valid product ID is required.');
};

const validateQuantity = (quantity) => {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_QUANTITY) {
    throw createError('Quantity must be a positive whole number.');
  }
};

const getContextSecret = () => {
  if (!process.env.JWT_SECRET) throw createError('Shopping context is not configured.', 503);
  return process.env.JWT_SECRET;
};

const issueProductContext = (userId, productIds) => {
  const ids = [...new Set(productIds.map(Number))].filter((id) => Number.isSafeInteger(id) && id > 0);
  const payload = Buffer.from(JSON.stringify({
    userId: Number(userId),
    productIds: ids,
    expiresAt: Date.now() + CONTEXT_TTL_MS
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', getContextSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
};

const verifyProductContext = (token, userId) => {
  if (typeof token !== 'string' || token.length > 4096) return [];
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return [];
  const expected = crypto.createHmac('sha256', getContextSecret()).update(payload).digest();
  let received;
  try {
    received = Buffer.from(signature, 'base64url');
  } catch {
    return [];
  }
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return [];
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (Number(data.userId) !== Number(userId)
        || !Number.isFinite(data.expiresAt)
        || data.expiresAt < Date.now()
        || !Array.isArray(data.productIds)) {
      return [];
    }
    return data.productIds.filter((id) => Number.isSafeInteger(id) && id > 0);
  } catch {
    return [];
  }
};

const searchProducts = async (args, userId) => {
  validateSearchArgs(args);
  const values = [];
  const conditions = [
    'is_active = TRUE',
    'stock_quantity > 0',
    'selling_price > 0'
  ];

  const terms = String(args.query || '')
    .trim()
    .split(/\s+/)
    .map((term) => term.replace(/[%_]/g, ''))
    .filter(Boolean)
    .slice(0, 8);
  for (const term of terms) {
    const placeholder = `$${values.length + 1}`;
    const pattern = `%${term}%`;
    conditions.push(`(
      name ILIKE ${placeholder}
      OR COALESCE(category, '') ILIKE ${placeholder}
      OR COALESCE(brand, '') ILIKE ${placeholder}
      OR COALESCE(sku, '') ILIKE ${placeholder}
      OR COALESCE(description, '') ILIKE ${placeholder}
    )`);
    values.push(pattern);
  }
  for (const [field, column] of [['category', 'category'], ['brand', 'brand']]) {
    if (args[field]?.trim()) {
      values.push(`%${args[field].trim()}%`);
      conditions.push(`COALESCE(${column}, '') ILIKE $${values.length}`);
    }
  }
  for (const [field, operator] of [['min_price', '>='], ['max_price', '<=']]) {
    if (args[field] !== undefined) {
      values.push(args[field]);
      conditions.push(`selling_price ${operator} $${values.length}`);
    }
  }

  const sortBy = args.sort_by || (
    args.min_price !== undefined || args.max_price !== undefined ? 'cheapest' : 'match'
  );
  const orderBy = sortBy === 'cheapest'
    ? 'selling_price ASC, name ASC'
    : sortBy === 'most_expensive'
      ? 'selling_price DESC, name ASC'
      : 'name ASC';
  values.push(args.limit || MAX_RESULTS);
  const result = await pool.query(
    `SELECT id, name, sku, category, brand, description, selling_price, stock_quantity, image_url
     FROM products
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}
     LIMIT $${values.length}`,
    values
  );
  const products = result.rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    sku: row.sku || '',
    category: row.category || '',
    brand: row.brand || '',
    description: row.description || '',
    selling_price: Number(row.selling_price),
    stock_quantity: Number(row.stock_quantity),
    image_url: row.image_url || null
  }));
  return {
    title: products.length ? 'Products from the current catalog' : 'No matching in-stock products',
    products,
    recommended_product_id: sortBy === 'cheapest' ? products[0]?.id ?? null : null,
    sort_by: sortBy,
    context_token: products.length ? issueProductContext(userId, products.map((product) => product.id)) : null,
    note: 'Prices and availability are read from the live store catalog.'
  };
};

const parseCartItems = (items) => {
  if (!Array.isArray(items) || items.length > MAX_CART_ITEMS) {
    throw createError(`Cart must contain no more than ${MAX_CART_ITEMS} items.`);
  }
  const quantities = new Map();
  for (const item of items) {
    const productId = Number(item?.productId ?? item?.product_id ?? item?.id);
    const quantity = Number(item?.quantity);
    if (!Number.isSafeInteger(productId) || productId <= 0) {
      throw createError('The cart contains an invalid product.');
    }
    validateQuantity(quantity);
    const nextQuantity = (quantities.get(productId) || 0) + quantity;
    validateQuantity(nextQuantity);
    quantities.set(productId, nextQuantity);
  }
  return [...quantities].map(([productId, quantity]) => ({ productId, quantity }));
};

const getCartSnapshot = async (items, userId) => {
  const parsedItems = parseCartItems(items);
  if (!parsedItems.length) {
    return {
      items: [],
      subtotal: 0,
      tax: 0,
      total: 0,
      context_token: issueProductContext(userId, [])
    };
  }
  const ids = parsedItems.map((item) => item.productId);
  const result = await pool.query(
    `SELECT id, name, sku, category, brand, description, selling_price, stock_quantity, image_url
     FROM products
     WHERE is_active = TRUE AND id = ANY($1::int[])
     ORDER BY id`,
    [ids]
  );
  const byId = new Map(result.rows.map((row) => [Number(row.id), row]));
  if (byId.size !== ids.length) {
    throw createError('A cart product is no longer available. Remove it and try again.', 409);
  }

  const invoice = [];
  let subtotal = 0;
  for (const item of parsedItems) {
    const product = byId.get(item.productId);
    if (Number(product.stock_quantity) < item.quantity) {
      throw createError(`Only ${Number(product.stock_quantity)} units of ${product.name} are currently available.`, 409);
    }
    const price = Number(product.selling_price);
    if (!Number.isFinite(price) || price <= 0) {
      throw createError(`${product.name} does not have a valid current price.`, 409);
    }
    subtotal += item.quantity * price;
    if (!Number.isSafeInteger(Math.round(subtotal * 100)) || subtotal > MAX_ORDER_TOTAL / 1.18) {
      throw createError('The cart exceeds the maximum supported checkout total.', 400);
    }
    invoice.push({ productId: item.productId, quantity: item.quantity, rate: price });
  }

  const totals = calculateInvoiceTotals(invoice, 18);
  if (totals.total > MAX_ORDER_TOTAL) {
    throw createError('The cart exceeds the maximum supported checkout total.', 400);
  }
  const totalById = new Map(totals.items.map((item) => [item.productId, item]));
  const cartItems = parsedItems.map((item) => {
    const product = byId.get(item.productId);
    const total = totalById.get(item.productId);
    return {
      id: item.productId,
      name: product.name,
      sku: product.sku || '',
      category: product.category || '',
      brand: product.brand || '',
      description: product.description || '',
      selling_price: Number(product.selling_price),
      stock_quantity: Number(product.stock_quantity),
      image_url: product.image_url || null,
      quantity: item.quantity,
      gst_amount: total.gstAmount,
      line_total: total.lineTotal
    };
  });
  return {
    items: cartItems,
    subtotal: totals.subtotal,
    tax: totals.tax,
    total: totals.total,
    context_token: issueProductContext(userId, ids)
  };
};

const validateShoppingToolArguments = (name, args) => {
  const allowed = {
    search_products: ['query', 'category', 'brand', 'min_price', 'max_price', 'sort_by', 'limit'],
    add_to_cart: ['product_id', 'quantity'],
    update_cart_quantity: ['product_id', 'quantity'],
    remove_from_cart: ['product_id'],
    get_cart: []
  }[name];
  if (!allowed) throw createError('Requested shopping tool is not available.');
  assertOnlyKeys(args, allowed);
  if (name === 'search_products') validateSearchArgs(args);
  if (name === 'add_to_cart' || name === 'update_cart_quantity' || name === 'remove_from_cart') {
    validateProductId(args.product_id);
  }
  if (name === 'add_to_cart') {
    if (args.quantity !== undefined) validateQuantity(args.quantity);
  }
  if (name === 'update_cart_quantity') validateQuantity(args.quantity);
};

const executeShoppingTool = async ({ name, args, userId, cart = [], allowedProductIds = new Set() }) => {
  validateShoppingToolArguments(name, args);
  if (name === 'search_products') {
    return { result: await searchProducts(args, userId) };
  }
  if (name === 'get_cart') {
    const snapshot = await getCartSnapshot(cart, userId);
    return { result: { title: 'Your verified cart', cart: snapshot }, cart: snapshot };
  }

  const currentItems = parseCartItems(cart);
  if (name === 'add_to_cart') {
    if (!allowedProductIds.has(args.product_id)) {
      throw createError('Please choose a product from the current product results before adding it.', 409);
    }
    const existing = currentItems.find((item) => item.productId === args.product_id);
    const quantity = (existing?.quantity || 0) + (args.quantity || 1);
    validateQuantity(quantity);
    const nextItems = existing
      ? currentItems.map((item) => item.productId === args.product_id ? { ...item, quantity } : item)
      : [...currentItems, { productId: args.product_id, quantity }];
    const snapshot = await getCartSnapshot(nextItems, userId);
    return {
      result: { title: 'Cart updated', action: 'added', product_id: args.product_id, cart: snapshot },
      cart: snapshot
    };
  }

  const existing = currentItems.find((item) => item.productId === args.product_id);
  if (!existing) throw createError('That product is not in your cart.');
  const nextItems = name === 'remove_from_cart'
    ? currentItems.filter((item) => item.productId !== args.product_id)
    : currentItems.map((item) => item.productId === args.product_id
      ? { ...item, quantity: args.quantity }
      : item);
  const snapshot = await getCartSnapshot(nextItems, userId);
  return {
    result: {
      title: 'Cart updated',
      action: name === 'remove_from_cart' ? 'removed' : 'quantity_updated',
      product_id: args.product_id,
      cart: snapshot
    },
    cart: snapshot
  };
};

const getProductsForContext = async (productIds) => {
  const ids = [...new Set(productIds)];
  if (!ids.length) return [];
  const result = await pool.query(
    `SELECT id, name, sku, category, brand, description, selling_price, stock_quantity
     FROM products
     WHERE is_active = TRUE AND stock_quantity > 0 AND selling_price > 0 AND id = ANY($1::int[])
     ORDER BY id
     LIMIT ${MAX_RESULTS * 5}`,
    [ids]
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    sku: row.sku || '',
    category: row.category || '',
    brand: row.brand || '',
    description: row.description || '',
    selling_price: Number(row.selling_price),
    stock_quantity: Number(row.stock_quantity)
  }));
};

const verifiedContextIds = (tokens, userId) => new Set(
  tokens.flatMap((token) => verifyProductContext(token, userId))
);

module.exports = {
  shoppingToolDefinitions,
  toolDefinitionsForCustomer,
  searchProducts,
  validateShoppingToolArguments,
  issueProductContext,
  verifyProductContext,
  verifiedContextIds,
  getProductsForContext,
  getCartSnapshot,
  executeShoppingTool
};
