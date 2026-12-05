/**
 * Calculates compound interest for a given principal.
 */
export function calculateCompoundInterest(
  principal: number,
  annualRate: number,
  years: number,
): number {
  return principal * Math.pow(1 + annualRate, years);
}

export const formatCurrency = (amount: number, currency = 'USD'): string => {
  return `${currency} ${amount.toFixed(2)}`;
};
