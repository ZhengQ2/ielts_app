import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeCentrePrices,
  parsePublishedPrice,
  summarizePublishedPrices,
} from '../src/price.ts';

test('published prices retain their source text and derive numeric fields', () => {
  assert.deepEqual(parsePublishedPrice('CAD 379'), {
    priceText: 'CAD 379',
    parsedCurrency: 'CAD',
    parsedPrice: 379,
    priceParseStatus: 'verified',
  });
  assert.deepEqual(parsePublishedPrice('AED ١٬٤٧٠'), {
    priceText: 'AED ١٬٤٧٠',
    parsedCurrency: 'AED',
    parsedPrice: 1470,
    priceParseStatus: 'verified',
  });
});

test('three-decimal published prices are not inflated by 1000x', () => {
  assert.equal(parsePublishedPrice('CAD 431.550').parsedPrice, 431.55);
  assert.equal(parsePublishedPrice('CAD 389.000').parsedPrice, 389);
  assert.equal(parsePublishedPrice('CAD 346.500').parsedPrice, 346.5);
  assert.equal(parsePublishedPrice('GBP 270.000').parsedPrice, 270);
  assert.equal(parsePublishedPrice('USD 375.000').parsedPrice, 375);
  assert.equal(parsePublishedPrice('SGD 454.000').parsedPrice, 454);
  assert.equal(parsePublishedPrice('MYR 960.000').parsedPrice, 960);
  assert.equal(parsePublishedPrice('OMR 106.000').parsedPrice, 106);
  assert.equal(parsePublishedPrice('OMR 78.000').parsedPrice, 78);
  assert.equal(parsePublishedPrice('KWD 64.500').parsedPrice, 64.5);
  assert.equal(parsePublishedPrice('BHD 88.000').parsedPrice, 88);
  assert.equal(parsePublishedPrice('AED 1390.000').parsedPrice, 1390);
  assert.equal(parsePublishedPrice('AED 1514.290').parsedPrice, 1514.29);
  assert.equal(parsePublishedPrice('TRY 12000.000').parsedPrice, 12000);
  assert.equal(parsePublishedPrice('VND 4664000.000').parsedPrice, 4664000);
  assert.equal(parsePublishedPrice('IDR 3600000.000').parsedPrice, 3600000);
  assert.equal(parsePublishedPrice('XAF 217000.000').parsedPrice, 217000);
  assert.equal(parsePublishedPrice('OMR ٧٨٫٥٠٠').parsedPrice, 78.5);
  assert.equal(parsePublishedPrice('USD 1,234.500').parsedPrice, 1234.5);
});

test('dot-grouped thousands remain integers for locales that use dot grouping', () => {
  assert.equal(parsePublishedPrice('BRL 1.350').parsedPrice, 1350);
  assert.equal(parsePublishedPrice('TRY 12.210').parsedPrice, 12210);
  assert.equal(parsePublishedPrice('COP 1.129.000').parsedPrice, 1129000);
  assert.equal(parsePublishedPrice('IDR 3.600.000').parsedPrice, 3600000);
  assert.equal(parsePublishedPrice('VND 4.664.000').parsedPrice, 4664000);
  assert.equal(parsePublishedPrice('CLP 273.000').parsedPrice, 273000);
  assert.equal(parsePublishedPrice('BRL 1.350,50').parsedPrice, 1350.5);
});

test('malformed separator patterns stay unparsed instead of inflating', () => {
  assert.equal(parsePublishedPrice('CAD 12.3456').priceParseStatus, 'unparsed');
  assert.equal(parsePublishedPrice('CAD 1.23.45').priceParseStatus, 'unparsed');
});

test('unsupported price text stays visible but is not treated as numeric', () => {
  assert.deepEqual(parsePublishedPrice('Contact centre for fee'), {
    priceText: 'Contact centre for fee',
    parsedCurrency: null,
    parsedPrice: null,
    priceParseStatus: 'unparsed',
  });
});

test('normalizeCentrePrices repairs stale offering and summary prices from source text', () => {
  const repaired = normalizeCentrePrices({
    offerings: [
      {
        label: 'Academic Test',
        kind: 'academic' as const,
        format: 'computer_delivered' as const,
        priceText: 'AED 1514.290',
        parsedCurrency: 'AED',
        parsedPrice: 1514290,
        priceParseStatus: 'verified' as const,
      },
      {
        label: 'Academic Test',
        kind: 'academic' as const,
        format: 'computer_delivered' as const,
        priceText: 'AED 1590.00',
        parsedCurrency: 'AED',
        parsedPrice: 1590,
        priceParseStatus: 'verified' as const,
      },
    ],
    priceFromText: 'AED 1590.00',
    parsedPriceFrom: 1590,
    parsedCurrency: 'AED',
  });

  assert.equal(repaired.offerings[0]?.parsedPrice, 1514.29);
  assert.equal(repaired.priceFromText, 'AED 1514.290');
  assert.equal(repaired.parsedPriceFrom, 1514.29);
  assert.deepEqual(summarizePublishedPrices(repaired.offerings), {
    priceFromText: 'AED 1514.290',
    parsedPriceFrom: 1514.29,
    parsedCurrency: 'AED',
  });
});
