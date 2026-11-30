const imageUrl = (photoId) =>
  `https://images.unsplash.com/photo-${photoId}?auto=format&fit=crop&w=640&q=80`;

const productImageUrls = {
  'slippers': imageUrl('1543163521-1bf539c55dd2'),
  'desk organizer': imageUrl('1498050108023-c5249f4df085'),
  'cold pressed oil': imageUrl('1474979266404-7eaacbcd87c5'),
  'stainless steel bottle': imageUrl('1602143407151-7111542de6e8'),
  'a4 copy paper': imageUrl('1531346878377-a5be20888e57'),
  'power bank': imageUrl('1609091839311-d5365f9ff1c5'),
  'gym gloves': imageUrl('1517836357463-d25dfeac3438'),
  'mixed dry fruits': imageUrl('1515543237350-b3eea1ec8082'),
  'cotton bedsheet': imageUrl('1631679706909-1844bbd07221'),
  'sunscreen spf 50': imageUrl('1608248543803-ba4f8c70ae0b'),
  'bluetooth speaker': imageUrl('1608043152269-423dbba4e7e1'),
  'usb-c fast charger': imageUrl('1583863788434-e58a36330cf0'),
  'running shoes': imageUrl('1542291026-7eec264c27ff'),
  'school backpack': imageUrl('1553062407-98eeb64c6a62'),
  'sunglasses': imageUrl('1511499767150-a48a237f0083'),
  'badminton racket': imageUrl('1622279457486-62dcc4a431d6'),
  'women kurta': imageUrl('1521572163474-6864f9cf17ab'),
  'cricket bat': imageUrl('1531415074968-036ba1b575da'),
  'ball point pen pack': imageUrl('1583485088034-697b5bc54ccd'),
  'basmati rice': imageUrl('1586201375761-83865001e31c'),
  'hand wash': imageUrl('1556229010-6c3f2c9ca5f8'),
  'wireless mouse': imageUrl('1527814050087-3793815479db'),
  'electric kettle': imageUrl('1556911220-bff31c812dba'),
  'football': imageUrl('1579952363873-27f3bade9f55'),
  'slim fit jeans': imageUrl('1542272604-787c3835535d'),
  'organic honey': imageUrl('1587049352851-8d4e89133924'),
  'premium atta': imageUrl('1509440159596-0249088772ff'),
  'masala tea': imageUrl('1544787219-7f47ccb76574'),
  'face wash': imageUrl('1556229010-6c3f2c9ca5f8'),
  'non-stick fry pan': imageUrl('1556911220-bff31c812dba'),
  'travel duffle bag': imageUrl('1553062407-98eeb64c6a62'),
  'dinner set': imageUrl('1603199506016-b9a594b593c0'),
  'perfume': imageUrl('1594035910387-fea47794261f'),
  'mixer grinder': imageUrl('1556911220-bff31c812dba'),
  'stapler kit': imageUrl('1531346878377-a5be20888e57'),
  'leather wallet': imageUrl('1627123424574-724758594e93'),
  'smart led tv': imageUrl('1593359677879-a4bb92f829d1'),
  'toor dal': imageUrl('1515543237350-b3eea1ec8082'),
  'hair serum': imageUrl('1608248543803-ba4f8c70ae0b'),
  'whiteboard marker': imageUrl('1531346878377-a5be20888e57'),
  'laptop backpack': imageUrl('1553062407-98eeb64c6a62')
};

export const getProductImageUrl = (product) => {
  if (typeof product?.name !== 'string') return null;

  const productName = product.name
    .trim()
    .replace(/\s+(classic|premium|essential|plus)$/i, '')
    .toLowerCase();

  return productImageUrls[productName] || null;
};
