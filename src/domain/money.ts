import type { RoundingMode } from './types.js';

/**
 * Divide numerator by denominator using exact bigint arithmetic and explicit rounding.
 */
export function divideRound(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  if (denominator === 0n) {
    throw new RangeError('Division by zero in divideRound');
  }
  if (numerator === 0n) return 0n;

  const sign = (numerator < 0n) !== (denominator < 0n) ? -1n : 1n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;

  const quot = absNum / absDen;
  const rem = absNum % absDen;
  if (rem === 0n) return sign * quot;

  if (mode === 'TRUNC') {
    return sign * quot;
  }
  if (mode === 'FLOOR') {
    return sign > 0n ? quot : -(quot + 1n);
  }
  // CEIL
  return sign > 0n ? quot + 1n : -quot;
}

/**
 * Multiply value by ratio (num / den) with explicit rounding.
 */
export function scaleRational(
  value: bigint,
  num: bigint,
  den: bigint,
  mode: RoundingMode,
): bigint {
  return divideRound(value * num, den, mode);
}

/**
 * Round an atomic quantity down to a lot increment, returning both rounded quantity and exact residual.
 */
export function roundToLotIncrement(
  atomicQty: bigint,
  lotSizeAtomic: bigint,
): { readonly rounded: bigint; readonly residual: bigint } {
  if (lotSizeAtomic <= 0n) {
    throw new RangeError('lotSizeAtomic must be positive');
  }
  const rounded = (atomicQty / lotSizeAtomic) * lotSizeAtomic;
  const residual = atomicQty - rounded;
  return { rounded, residual };
}

/**
 * Convert an integer amount from one decimal precision to another with explicit rounding.
 */
export function convertDecimals(
  atomic: bigint,
  fromDecimals: number,
  toDecimals: number,
  mode: RoundingMode,
): bigint {
  if (fromDecimals === toDecimals) return atomic;
  if (toDecimals > fromDecimals) {
    const factor = 10n ** BigInt(toDecimals - fromDecimals);
    return atomic * factor;
  }
  const divisor = 10n ** BigInt(fromDecimals - toDecimals);
  return divideRound(atomic, divisor, mode);
}
