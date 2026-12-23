/** Price, GST and total for a package: the price is typed before GST, or including it. */
export function priceOf(p: Record<string, unknown>): {
  price: number;
  gstRate: number;
  gstAmount: number;
  total: number;
} {
  const entered = Number(p.price ?? 0);
  const gstRate = Number(p.gstRate ?? 0);
  if (p.priceIncludesGst) {
    const price = Math.round((entered * 100) / (100 + gstRate));
    return { price, gstRate, gstAmount: entered - price, total: entered };
  }
  const gstAmount = Math.round((entered * gstRate) / 100);
  return { price: entered, gstRate, gstAmount, total: entered + gstAmount };
}
