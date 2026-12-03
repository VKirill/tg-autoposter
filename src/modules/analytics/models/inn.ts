const INN10_COEFFICIENTS = [2, 4, 10, 3, 5, 9, 4, 6, 8] as const;
const INN12_FIRST_COEFFICIENTS = [7, 2, 4, 10, 3, 5, 9, 4, 6, 8] as const;
const INN12_SECOND_COEFFICIENTS = [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8] as const;

function checksum(digits: readonly number[], coefficients: readonly number[]): number {
  const sum = coefficients.reduce((total, coefficient, index) => {
    return total + coefficient * (digits[index] ?? 0);
  }, 0);
  return (sum % 11) % 10;
}

/** Russian tax id checksum: 10 digits for organisations, 12 for people. */
export function isValidInn(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const digits = [...value].map((digit) => Number(digit));
  if (digits.length === 10) {
    return checksum(digits, INN10_COEFFICIENTS) === digits[9];
  }
  if (digits.length === 12) {
    return (
      checksum(digits, INN12_FIRST_COEFFICIENTS) === digits[10] &&
      checksum(digits, INN12_SECOND_COEFFICIENTS) === digits[11]
    );
  }
  return false;
}
