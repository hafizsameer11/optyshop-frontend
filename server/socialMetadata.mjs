const FALLBACK_IMAGE = '/assets/images/frame1.png';

const asText = (value) => (value == null ? '' : String(value));

export const escapeHtml = (value) =>
  asText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const parseList = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return value ? [value] : [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [value];
  }
};

const firstImage = (product) => {
  const directImages = [
    ...parseList(product?.images),
    product?.image,
    product?.thumbnail,
  ];
  const colorImages = parseList(product?.color_images).flatMap((color) => {
    if (!color) return [];
    if (typeof color === 'string') return [color];
    return [...parseList(color.primaryImage), ...parseList(color.images)];
  });
  const first = [...directImages, ...colorImages].find(
    (image) => typeof image === 'string' && image.trim() !== ''
  );
  return first || FALLBACK_IMAGE;
};

export const absoluteUrl = (value, siteUrl, assetOrigin) => {
  const url = asText(value).trim();
  if (!url) return new URL(FALLBACK_IMAGE, siteUrl).toString();
  if (/^https:\/\//i.test(url)) return url;
  // HTTP media would be blocked by the HTTPS storefront. Prefer its secure equivalent.
  if (/^http:\/\//i.test(url)) return `https://${url.slice('http://'.length)}`;
  if (url === FALLBACK_IMAGE || url.startsWith('/assets/')) {
    return new URL(url.startsWith('/') ? url : `/${url}`, siteUrl).toString();
  }
  const secureAssetOrigin = new URL(assetOrigin).origin.replace(/^http:/i, 'https:');
  return new URL(url.startsWith('/') ? url : `/${url}`, secureAssetOrigin).toString();
};

const toPrice = (product) => {
  const candidates = [
    product?.currentVariantPrice,
    product?.price,
    product?.sale_price,
    product?.discounted_price,
  ];
  for (const candidate of candidates) {
    const numeric = Number.parseFloat(candidate);
    if (Number.isFinite(numeric)) return numeric.toFixed(2);
  }
  return null;
};

export const productMetadata = (product, { siteUrl, assetOrigin, apiUrl, slug }) => {
  const canonicalUrl = new URL(`/shop/product/${encodeURIComponent(slug)}`, siteUrl).toString();
  const name = asText(product?.name || product?.title || 'Product').trim();
  const price = toPrice(product);
  const rawDescription = asText(
    product?.short_description || product?.description || product?.seo_description || ''
  )
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const descriptionBase = rawDescription || `Discover ${name} at Opty Shops.`;
  const description = price ? `${descriptionBase} Price: €${price}.` : descriptionBase;

  return {
    canonicalUrl,
    title: `${name} | OPTYSHOPS`,
    description: description.slice(0, 300),
    image: absoluteUrl(firstImage(product), siteUrl, assetOrigin || apiUrl),
    price,
    currency: asText(product?.currency || 'EUR').toUpperCase(),
  };
};

export const metadataTags = (metadata) => {
  const fields = [
    `<title>${escapeHtml(metadata.title)}</title>`,
    `<meta name="description" content="${escapeHtml(metadata.description)}">`,
    `<link rel="canonical" href="${escapeHtml(metadata.canonicalUrl)}">`,
    `<meta property="og:type" content="product">`,
    `<meta property="og:site_name" content="OPTYSHOPS">`,
    `<meta property="og:title" content="${escapeHtml(metadata.title)}">`,
    `<meta property="og:description" content="${escapeHtml(metadata.description)}">`,
    `<meta property="og:image" content="${escapeHtml(metadata.image)}">`,
    `<meta property="og:image:secure_url" content="${escapeHtml(metadata.image)}">`,
    `<meta property="og:url" content="${escapeHtml(metadata.canonicalUrl)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeHtml(metadata.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(metadata.description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(metadata.image)}">`,
  ];

  if (metadata.price) {
    fields.push(
      `<meta property="product:price:amount" content="${escapeHtml(metadata.price)}">`,
      `<meta property="product:price:currency" content="${escapeHtml(metadata.currency)}">`
    );
  }
  return fields.join('\n    ');
};

export const injectProductMetadata = (html, metadata) => {
  const withoutStaticTitle = html.replace(/<title>[^<]*<\/title>/i, '');
  return withoutStaticTitle.replace(/<\/head>/i, `    ${metadataTags(metadata)}\n  </head>`);
};
