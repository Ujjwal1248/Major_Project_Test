const assert = require('node:assert/strict');
const test = require('node:test');
const { getDemoProductPrice } = require('../utils/demo-product-pricing');

const listedProducts = [
  'Slippers', 'Desk Organizer Plus', 'Cold Pressed Oil Plus', 'Stainless Steel Bottle Plus',
  'A4 Copy Paper Plus', 'Power Bank Essential', 'Gym Gloves Essential', 'Mixed Dry Fruits Essential',
  'Cotton Bedsheet Essential', 'Sunscreen SPF 50 Essential', 'Bluetooth Speaker Essential',
  'USB-C Fast Charger Essential', 'Running Shoes Essential', 'School Backpack Premium',
  'Sunglasses Premium', 'Badminton Racket Premium', 'Women Kurta Premium', 'Desk Organizer Premium',
  'Cricket Bat Premium', 'Ball Point Pen Pack Premium', 'Basmati Rice Premium', 'Hand Wash Classic',
  'Wireless Mouse Classic', 'Electric Kettle Classic', 'Women Kurta Classic', 'Football Classic',
  'Cold Pressed Oil Classic', 'Stainless Steel Bottle Classic', 'Slim Fit Jeans Classic',
  'Organic Honey Plus', 'Gym Gloves Plus', 'Electric Kettle Plus', 'Premium Atta Plus', 'Masala Tea Plus',
  'Face Wash Plus', 'USB-C Fast Charger Plus', 'Non-Stick Fry Pan Plus', 'Travel Duffle Bag Essential',
  'Dinner Set Essential', 'Perfume Essential', 'Premium Atta Essential', 'Mixer Grinder Essential',
  'Cold Pressed Oil Essential', 'Ball Point Pen Pack Essential', 'Travel Duffle Bag Premium',
  'Stapler Kit Premium', 'Leather Wallet Premium', 'Cotton Bedsheet Premium', 'Smart LED TV Premium',
  'Cold Pressed Oil Premium', 'Toor Dal Premium', 'Non-Stick Fry Pan Premium', 'Hand Wash Classic',
  'Hair Serum Classic', 'Whiteboard Marker Classic', 'Laptop Backpack Classic', 'Football Classic',
  'Bluetooth Speaker Classic', 'USB-C Fast Charger Classic', 'Running Shoes Classic'
];

test('assigns believable rupee prices to all 60 listed products', () => {
  assert.equal(listedProducts.length, 60);
  for (const name of listedProducts) {
    const price = getDemoProductPrice(name);
    assert.ok(Number.isInteger(price) && price > 0 && price < 100000, `${name} has no plausible price`);
  }
});

test('uses product tiers and leaves unknown product prices unchanged', () => {
  assert.ok(getDemoProductPrice('Smart LED TV Premium') > getDemoProductPrice('Smart LED TV Classic'));
  assert.ok(getDemoProductPrice('Smart LED TV Essential') < getDemoProductPrice('Smart LED TV Classic'));
  assert.equal(getDemoProductPrice('Unknown item'), null);
});
