const requiredMetadata = [
  "vendor", "legalName", "sellerCountry", "supportEmail", "websiteUrl", "privacyUrl",
  "termsUrl", "refundPolicyUrl", "supportPolicyUrl", "updateUrl",
];

function validHttps(value) {
  if (typeof value !== "string" || !/^https:\/\//i.test(value)) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
}

export function distributionSettings(product, publishUrl) {
  const settings = { publishUrl };
  for (const key of [...requiredMetadata, "supportResponseHours", "updatesEnabled"]) settings[key] = product?.[key];
  return settings;
}

export function evaluateDistributionSettings(product) {
  const publishUrl = product?.publishUrl;
  const missingMetadata = requiredMetadata.filter((field) => typeof product?.[field] !== "string" || !product[field].trim());
  if (!Number.isInteger(product?.supportResponseHours) || product.supportResponseHours <= 0) {
    missingMetadata.push("supportResponseHours");
  }
  const invalidMetadata = [];
  if (product?.supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(product.supportEmail))) invalidMetadata.push("supportEmail");
  if (product?.sellerCountry && !/^[A-Z]{2}$/.test(String(product.sellerCountry))) invalidMetadata.push("sellerCountry");
  for (const field of ["websiteUrl", "privacyUrl", "termsUrl", "refundPolicyUrl", "supportPolicyUrl", "updateUrl"]) {
    if (product?.[field] && !validHttps(product[field])) invalidMetadata.push(field);
  }
  const updateChannelEnabled = product?.updatesEnabled === true
    && validHttps(product?.updateUrl)
    && publishUrl === product.updateUrl;
  const metadataComplete = missingMetadata.length === 0 && invalidMetadata.length === 0;
  return { updateChannelEnabled, metadataComplete, missingMetadata, invalidMetadata };
}
