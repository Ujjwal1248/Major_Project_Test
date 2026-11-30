const assert = require('node:assert/strict');
const test = require('node:test');
const { productSchema } = require('../validation/validation');
const { normalizeExternalImageUrl, resolveProductImageUrl } = require('../utils/external-image-url');

test('accepts and normalizes public HTTP and HTTPS image URLs', () => {
  assert.equal(
    normalizeExternalImageUrl(' https://images.example.com/product photo.jpg '),
    'https://images.example.com/product%20photo.jpg'
  );
  assert.equal(normalizeExternalImageUrl('http://images.example.com/item.png'), 'http://images.example.com/item.png');
});

test('rejects local paths and non-HTTP URL schemes', () => {
  for (const value of [
    '/uploads/product.jpg',
    'javascript:alert(1)',
    'file:///tmp/product.jpg',
    'https://user:password@images.example.com/product.jpg'
  ]) {
    assert.throws(() => normalizeExternalImageUrl(value), { statusCode: 400 });
  }
});

test('product request validation allows blank legacy-compatible fields but rejects local image paths', () => {
  const product = {
    name: 'Sample product',
    cost_price: 1,
    selling_price: 2,
    stock_quantity: 1
  };
  assert.equal(productSchema.validate(product).error, undefined);
  assert.equal(productSchema.validate({ ...product, image_url: '' }).error, undefined);
  assert.equal(productSchema.validate({ ...product, image_url: 'https://images.example.com/item.png' }).error, undefined);
  assert.ok(productSchema.validate({ ...product, image_url: '/uploads/item.png' }).error);
});

test('preserves stored image URLs unless a replacement or explicit removal is requested', () => {
  const legacyPath = '/uploads/previous-image.webp';
  const existingUrl = 'https://images.example.com/original.jpg?size=400';

  assert.equal(resolveProductImageUrl(legacyPath, undefined), legacyPath);
  assert.equal(resolveProductImageUrl(existingUrl, existingUrl), existingUrl);
  assert.equal(resolveProductImageUrl(existingUrl, 'https://images.example.com/new.jpg'), 'https://images.example.com/new.jpg');
  assert.equal(resolveProductImageUrl(existingUrl, '', true), null);
});
