import type { Centre, TestOffering } from './types.ts';

const CURRENCY_RE = /\b([A-Z]{3})\b/;
const PRICE_NUMBER_RE = /[\p{Number}][\p{Number}\s.,'’٬٫]*/u;

/**
 * Currencies strong enough that a 2-digit IELTS fee (e.g. `KWD 64.000`,
 * `OMR 78.000`, `BHD 88.000`) is plausible while a 10,000–99,999 fee is not.
 * Used only when a single dot is followed by exactly three digits (`dd.ddd`).
 */
const TWO_DIGIT_DECIMAL_CURRENCIES = new Set([
  'AUD', 'BHD', 'BND', 'CAD', 'CHF', 'EUR', 'GBP', 'GIP',
  'JOD', 'KWD', 'KYD', 'NZD', 'OMR', 'SGD', 'TND', 'USD',
]);

/**
 * Low-unit currencies whose IELTS fees sit in the 100,000–999,999 range, where
 * a single dot followed by three digits (`ddd.ddd`, e.g. `CLP 273.000`) is a
 * thousands separator rather than three fractional places.
 */
const HUNDRED_THOUSAND_DOT_GROUP_CURRENCIES = new Set([
  'AMD', 'ARS', 'CLP', 'COP', 'CRC', 'GNF', 'HUF', 'IDR', 'IQD', 'IRR',
  'KHR', 'KRW', 'KZT', 'LAK', 'LBP', 'MMK', 'MNT', 'MWK', 'NGN', 'PYG',
  'RWF', 'SLL', 'SYP', 'TZS', 'UGX', 'UZS', 'VND', 'XAF', 'XOF', 'YER',
]);

const DIGIT_ZEROES = [
  0x0030, // ASCII
  0x0660, // Arabic-Indic
  0x06f0, // Eastern Arabic-Indic
  0x0966, // Devanagari
  0x09e6, // Bengali
  0x0a66, // Gurmukhi
  0x0ae6, // Gujarati
  0x0b66, // Oriya
  0x0be6, // Tamil
  0x0c66, // Telugu
  0x0ce6, // Kannada
  0x0d66, // Malayalam
  0x0e50, // Thai
  0x0ed0, // Lao
  0x0f20, // Tibetan
  0xff10, // Full-width
];

export interface ParsedPublishedPrice {
  priceText: string | null;
  parsedCurrency: string | null;
  parsedPrice: number | null;
  priceParseStatus: TestOffering['priceParseStatus'];
}

/** Preserve the published string while deriving safe numeric filter/sort fields. */
export function parsePublishedPrice(priceText: string | null): ParsedPublishedPrice {
  if (!priceText?.trim()) {
    return {
      priceText: null,
      parsedCurrency: null,
      parsedPrice: null,
      priceParseStatus: 'missing',
    };
  }

  const source = priceText.trim();
  const currencyMatch = CURRENCY_RE.exec(source);
  if (!currencyMatch) {
    return {
      priceText: source,
      parsedCurrency: null,
      parsedPrice: null,
      priceParseStatus: 'unparsed',
    };
  }

  const parsedCurrency = currencyMatch[1]!;
  const afterCurrency = source.slice(currencyMatch.index + currencyMatch[0].length);
  const numberMatch = PRICE_NUMBER_RE.exec(afterCurrency);
  const normalized = numberMatch ? normalizePriceNumber(numberMatch[0], parsedCurrency) : null;
  const parsedPrice = normalized === null ? null : Number(normalized);

  return {
    priceText: source,
    parsedCurrency: Number.isFinite(parsedPrice) ? parsedCurrency : null,
    parsedPrice: Number.isFinite(parsedPrice) ? parsedPrice : null,
    priceParseStatus: Number.isFinite(parsedPrice) ? 'verified' : 'unparsed',
  };
}

export interface PublishedPriceSummary {
  priceFromText: string | null;
  parsedPriceFrom: number | null;
  parsedCurrency: string | null;
}

/** Derive the lowest comparable published fee summary from a set of offerings. */
export function summarizePublishedPrices(
  offerings: readonly Pick<
    TestOffering,
    'priceText' | 'parsedCurrency' | 'parsedPrice' | 'priceParseStatus'
  >[],
): PublishedPriceSummary {
  const published = offerings.filter((offering) => Boolean(offering.priceText));
  if (!published.length) {
    return { priceFromText: null, parsedPriceFrom: null, parsedCurrency: null };
  }

  const parsed = published.filter(
    (offering) =>
      offering.priceParseStatus === 'verified' &&
      offering.parsedPrice !== null &&
      offering.parsedCurrency !== null,
  );
  const currencies = new Set(parsed.map((offering) => offering.parsedCurrency!));
  if (parsed.length > 0 && currencies.size === 1) {
    const cheapest = [...parsed].sort(
      (left, right) => left.parsedPrice! - right.parsedPrice!,
    )[0]!;
    return {
      priceFromText: cheapest.priceText,
      parsedPriceFrom: cheapest.parsedPrice,
      parsedCurrency: cheapest.parsedCurrency,
    };
  }

  // Preserve the source fee even when numeric comparison is unavailable.
  return {
    priceFromText: published[0]!.priceText,
    parsedPriceFrom: null,
    parsedCurrency: null,
  };
}

/** Re-derive numeric offering and summary price fields from authoritative source text. */
export function normalizeCentrePrices<
  T extends Pick<
    Centre,
    'offerings' | 'priceFromText' | 'parsedPriceFrom' | 'parsedCurrency'
  >,
>(centre: T): T {
  let offeringsChanged = false;
  const offerings = centre.offerings.map((offering) => {
    const parsed = parsePublishedPrice(offering.priceText);
    if (
      parsed.priceText === offering.priceText &&
      parsed.parsedCurrency === offering.parsedCurrency &&
      parsed.parsedPrice === offering.parsedPrice &&
      parsed.priceParseStatus === offering.priceParseStatus
    ) {
      return offering;
    }
    offeringsChanged = true;
    return {
      ...offering,
      ...parsed,
    };
  });

  const summary = summarizePublishedPrices(offerings);
  if (
    !offeringsChanged &&
    summary.priceFromText === centre.priceFromText &&
    summary.parsedPriceFrom === centre.parsedPriceFrom &&
    summary.parsedCurrency === centre.parsedCurrency
  ) {
    return centre;
  }

  return {
    ...centre,
    offerings,
    ...summary,
  };
}

function normalizePriceNumber(value: string, currency: string): string | null {
  let normalizedDigits = '';
  for (const char of value.trim()) {
    if (/\p{Number}/u.test(char)) {
      const digit = unicodeDigit(char);
      if (digit === null) return null;
      normalizedDigits += digit;
    } else {
      normalizedDigits += char;
    }
  }

  const withoutSpaces = normalizedDigits.replace(/[\s'’]/g, '');
  const hasArabicThousands = withoutSpaces.includes('٬');
  const hasArabicDecimal = withoutSpaces.includes('٫');
  const compact = withoutSpaces.replace(/٬/g, ',').replace(/٫/g, '.');
  if (!/^\d[\d,.]*$/.test(compact)) return null;

  const lastComma = compact.lastIndexOf(',');
  const lastDot = compact.lastIndexOf('.');
  let decimalSeparator: ',' | '.' | null = null;

  if (lastComma !== -1 && lastDot !== -1) {
    decimalSeparator = lastComma > lastDot ? ',' : '.';
  } else if (lastComma !== -1) {
    const pieces = compact.split(',');
    const head = pieces[0]!;
    const tail = pieces.at(-1)!;
    if (!hasArabicThousands) {
      if (pieces.length === 2 && (tail.length === 1 || tail.length === 2)) {
        decimalSeparator = ',';
      } else if (pieces.length === 2 && tail.length === 3 && (head.length >= 4 || head === '0')) {
        decimalSeparator = ',';
      }
    }
    if (decimalSeparator === null && !isValidGrouping(pieces, true)) {
      return null;
    }
  } else if (lastDot !== -1) {
    const pieces = compact.split('.');
    const head = pieces[0]!;
    const tail = pieces.at(-1)!;
    if (pieces.length === 2) {
      if (tail.length === 1 || tail.length === 2) {
        decimalSeparator = '.';
      } else if (tail.length === 3) {
        if (
          hasArabicDecimal ||
          head.length >= 4 ||
          head === '0' ||
          (head.length === 2 && TWO_DIGIT_DECIMAL_CURRENCIES.has(currency)) ||
          (head.length === 3 && !HUNDRED_THOUSAND_DOT_GROUP_CURRENCIES.has(currency))
        ) {
          decimalSeparator = '.';
        }
      } else {
        return null;
      }
    } else if (!isValidGrouping(pieces, false)) {
      return null;
    }
  }

  let integerPart = compact;
  let fractionPart = '';
  if (decimalSeparator) {
    const index = compact.lastIndexOf(decimalSeparator);
    integerPart = compact.slice(0, index);
    fractionPart = compact.slice(index + 1);
    const groupSeparator = decimalSeparator === '.' ? ',' : '.';
    if (integerPart.includes(decimalSeparator)) return null;
    if (integerPart.includes(groupSeparator)) {
      const groupPieces = integerPart.split(groupSeparator);
      if (!isValidGrouping(groupPieces, groupSeparator === ',')) return null;
    }
  }

  integerPart = integerPart.replace(/[,.]/g, '');
  if (!/^\d+$/.test(integerPart) || (fractionPart && !/^\d{1,3}$/.test(fractionPart))) {
    return null;
  }
  return fractionPart ? `${integerPart}.${fractionPart}` : integerPart;
}

function isValidGrouping(pieces: string[], allowIndianGrouping: boolean): boolean {
  if (pieces.length < 2) return false;
  const head = pieces[0]!;
  const rest = pieces.slice(1);
  if (head.length >= 1 && head.length <= 3 && rest.every((piece) => piece.length === 3)) {
    return true;
  }
  if (
    allowIndianGrouping &&
    pieces.length >= 3 &&
    head.length >= 1 &&
    head.length <= 2 &&
    rest.slice(0, -1).every((piece) => piece.length === 2) &&
    rest.at(-1)?.length === 3
  ) {
    return true;
  }
  return false;
}

function unicodeDigit(char: string): string | null {
  const codePoint = char.codePointAt(0);
  if (codePoint === undefined) return null;
  for (const zero of DIGIT_ZEROES) {
    const value = codePoint - zero;
    if (value >= 0 && value <= 9) return String(value);
  }
  return null;
}
