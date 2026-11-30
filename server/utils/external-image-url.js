const invalidImageUrl = (message = 'Image URL must be an HTTP or HTTPS URL') => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

const normalizeExternalImageUrl = (value) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw invalidImageUrl();
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw invalidImageUrl();
  }

  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw invalidImageUrl('Image URL must use HTTP or HTTPS and must not contain credentials');
  }
  if (url.href.length > 500) {
    throw invalidImageUrl('Image URL cannot exceed 500 characters');
  }
  return url.href;
};

const resolveProductImageUrl = (currentUrl, requestedUrl, shouldDelete = false) => {
  if (shouldDelete === true || shouldDelete === 'true' || requestedUrl === null) return null;
  if (!requestedUrl) return currentUrl ?? null;
  return requestedUrl === currentUrl ? currentUrl : normalizeExternalImageUrl(requestedUrl);
};

module.exports = { normalizeExternalImageUrl, resolveProductImageUrl };
