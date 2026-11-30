const priceRanges = {
  'wireless earbuds': [999, 4999],
  'usb-c fast charger': [299, 1499],
  'bluetooth speaker': [999, 5999],
  'smart led tv': [24999, 89999],
  'laptop backpack': [999, 3999],
  'mechanical keyboard': [1499, 6999],
  'wireless mouse': [299, 2499],
  'power bank': [699, 2999],
  'basmati rice': [199, 999],
  'toor dal': [99, 499],
  'cold pressed oil': [199, 799],
  'masala tea': [149, 699],
  'premium atta': [149, 599],
  'mixed dry fruits': [299, 1499],
  'dark chocolate': [99, 499],
  'organic honey': [199, 899],
  'non-stick fry pan': [599, 2999],
  'stainless steel bottle': [199, 1499],
  'food storage set': [299, 1999],
  'mixer grinder': [1999, 8999],
  'cotton bedsheet': [799, 3999],
  'electric kettle': [799, 3999],
  'dinner set': [999, 4999],
  'induction cooktop': [1499, 4999],
  'moisturizing body lotion': [149, 699],
  'herbal shampoo': [99, 599],
  'face wash': [99, 599],
  'sunscreen spf 50': [199, 999],
  'ayurvedic soap': [49, 299],
  'perfume': [299, 4999],
  'hair serum': [199, 999],
  'hand wash': [49, 399],
  'a4 copy paper': [199, 899],
  'ball point pen pack': [49, 299],
  'hardbound notebook': [49, 399],
  'desk organizer': [99, 999],
  'highlighter set': [99, 499],
  'whiteboard marker': [29, 199],
  'stapler kit': [99, 399],
  'school backpack': [499, 2999],
  'running shoes': [999, 9999],
  'yoga mat': [299, 1999],
  'cricket bat': [499, 5999],
  'football': [299, 2499],
  'resistance bands': [199, 999],
  'badminton racket': [499, 6999],
  'gym gloves': [199, 1499],
  'insulated sports bottle': [199, 999],
  'slim fit jeans': [799, 4999],
  'cotton polo shirt': [399, 2499],
  'formal shirt': [499, 2999],
  'casual sneakers': [999, 6999],
  'women kurta': [299, 2999],
  'leather wallet': [299, 2999],
  'sunglasses': [199, 4999],
  'travel duffle bag': [499, 4999],
  slippers: [199, 899]
};

const tierMultipliers = {
  classic: 1,
  essential: 0.9,
  plus: 1.15,
  premium: 1.35
};

const getDemoProductPrice = (name) => {
  if (typeof name !== 'string') return null;

  const match = name.trim().match(/^(.*?)(?:\s+(classic|essential|plus|premium))?$/i);
  if (!match) return null;

  const baseName = match[1].toLowerCase();
  const range = priceRanges[baseName];
  if (!range) return null;

  const tier = (match[2] || 'classic').toLowerCase();
  const midpoint = ((range[0] + range[1]) / 2) * tierMultipliers[tier];
  return Math.max(49, Math.round(midpoint / 100) * 100 - 1);
};

module.exports = { getDemoProductPrice };
