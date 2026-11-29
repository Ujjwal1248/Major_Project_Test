const transitions = {
  submit: { from: ['draft'], to: 'pending' },
  approve: { from: ['pending'], to: 'approved' },
  cancel: { from: ['draft', 'pending', 'approved'], to: 'cancelled' }
};

const getPurchaseOrderTransition = (status, action, hasReceivedGoods = false) => {
  const transition = transitions[action];
  if (!transition || !transition.from.includes(status)) return null;
  if (action === 'cancel' && hasReceivedGoods) return null;
  return transition.to;
};

const isValidReceiptQuantity = (ordered, received, requested) => (
  Number.isSafeInteger(Number(requested))
  && Number(requested) > 0
  && Number(requested) <= Number(ordered) - Number(received)
);

const getReceivedOrderStatus = (items) => (
  items.length > 0 && items.every((item) => Number(item.received_quantity) >= Number(item.quantity))
    ? 'received'
    : 'partially_received'
);

module.exports = {
  getPurchaseOrderTransition,
  isValidReceiptQuantity,
  getReceivedOrderStatus
};
