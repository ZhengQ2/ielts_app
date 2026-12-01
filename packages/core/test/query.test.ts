import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePriceRange,
  filterCentres,
  geoWithinBounds,
  operatorFacets,
  priceFilterCurrencies,
  priceFilterRange,
} from '../src/query.ts';
import type {
  Centre,
  Operator,
  OfferingDeliveryMode,
  TestCategory,
  TestKind,
  TestModule,
  TestOffering,
} from '../src/types.ts';
import { normaliseText } from '../src/text.ts';

test('a coordinate inside an ordinary map viewport is included', () => {
  assert.equal(
    geoWithinBounds(
      { lat: 43.65, lng: -79.38 },
      { north: 44, south: 43, west: -80, east: -79 },
    ),
    true,
  );
});

test('a coordinate outside the latitude range is excluded', () => {
  assert.equal(
    geoWithinBounds(
      { lat: 45, lng: -79.38 },
      { north: 44, south: 43, west: -80, east: -79 },
    ),
    false,
  );
});

test('a viewport crossing the antimeridian includes either side', () => {
  const bounds = { north: 20, south: -20, west: 170, east: -170 };
  assert.equal(geoWithinBounds({ lat: 0, lng: 175 }, bounds), true);
  assert.equal(geoWithinBounds({ lat: 0, lng: -175 }, bounds), true);
  assert.equal(geoWithinBounds({ lat: 0, lng: 0 }, bounds), false);
});

test('a viewport spanning the whole world accepts every longitude', () => {
  assert.equal(
    geoWithinBounds(
      { lat: 0, lng: 42 },
      { north: 90, south: -90, west: -190, east: 190 },
    ),
    true,
  );
});

test('free-text search includes local-language names and addresses', () => {
  const centre = {
    id: 'localized',
    name: 'English name',
    address: {
      raw: 'English address',
      lines: ['English address'],
      city: 'Guangzhou',
      region: null,
      postcode: null,
      country: 'CN',
    },
    localizations: [
      {
        locale: 'zh-CN',
        name: '广州雅思考场',
        address: '广东省广州市天河区体育东路',
        nameSource: 'admin',
        addressSource: 'amap',
      },
    ],
    isPublishable: true,
  } as unknown as Centre;

  const unrelated = {
    ...centre,
    id: 'unrelated',
    localizations: undefined,
  };
  assert.deepEqual(filterCentres([centre, unrelated], { q: '天河区' }).map((item) => item.id), [
    'localized',
  ]);
});

test('search normalization preserves Chinese and Devanagari scripts', () => {
  assert.equal(normaliseText('天河区'), '天河区');
  assert.equal(normaliseText('रानीप'), 'रानीप');
  assert.equal(normaliseText('São Paulo'), 'sao paulo');
});

test('free-text search includes merged contact information', () => {
  const centre = {
    id: 'contactable',
    name: 'Example Centre',
    address: {
      raw: '1 Test Street',
      lines: ['1 Test Street'],
      city: 'Calgary',
      region: 'AB',
      postcode: null,
      country: 'CA',
    },
    contact: {
      phones: ['+1 403 555 0100'],
      emails: ['help@example.test'],
      websites: ['https://example.test/ielts'],
    },
    isPublishable: true,
  } as unknown as Centre;

  assert.equal(filterCentres([centre], { q: 'help@example.test' }).length, 1);
  assert.equal(filterCentres([centre], { q: '403 555 0100' }).length, 1);
});

test('future openings remain searchable despite the ordinary price publication rule', () => {
  const centre = {
    id: 'future-opening',
    name: 'Future IELTS USA centre',
    address: {
      raw: 'New Haven, Connecticut',
      lines: ['New Haven', 'Connecticut'],
      city: 'New Haven',
      region: 'CT',
      postcode: null,
      country: 'US',
    },
    contact: { phones: [], emails: [], websites: [] },
    formats: ['computer_delivered'],
    offerings: [],
    isPublishable: false,
    futureOpening: {
      source: 'ielts_usa_network',
      sourceUrl: 'https://go.ieltsusa.org/TestCenterNetwork',
      sourceLabel: 'New Haven, CT',
    },
  } as unknown as Centre;

  assert.deepEqual(
    filterCentres([centre], { q: 'New Haven' }).map((item) => item.id),
    ['future-opening'],
  );
});

test('test kind and delivery mode must match the same offering', () => {
  const centre = offeringCentre('split', [
    offering('Academic on computer', 'academic', 'computer_delivered', 320),
    offering('General Training on paper', 'general_training', 'paper_based', 300),
  ]);

  assert.equal(
    filterCentres([centre], {
      testKinds: ['academic'],
      deliveryModes: ['paper_based'],
    }).length,
    0,
  );
  assert.equal(
    filterCentres([centre], {
      testKinds: ['academic'],
      deliveryModes: ['computer_delivered'],
    }).length,
    1,
  );
});

test('module and UKVI/SELT category match independently on one offering', () => {
  const centre = offeringCentre('two-dimensional', [
    offering('IELTS Academic on computer', 'academic', 'computer_delivered', 320),
    offering('IELTS General Training on paper', 'general_training', 'paper_based', 300),
    offering('IELTS UKVI Academic on computer', 'ukvi', 'computer_delivered', 410),
    offering('IELTS UKVI General Training on paper', 'ukvi', 'paper_based', 400),
    offering('IELTS SELT Online AC', 'other', 'computer_delivered', 390),
    offering('IELTS Life Skills A1', 'life_skills', 'computer_delivered', 180),
  ]);

  const standardAcademic = filterCentres([centre], {
    testModules: ['academic'],
    testCategories: ['standard'],
  });
  assert.deepEqual(
    standardAcademic[0]?.offerings.map((item) => item.label),
    ['IELTS Academic on computer'],
  );
  assert.equal(standardAcademic[0]?.parsedPriceFrom, 320);

  const secureAcademic = filterCentres([centre], {
    testModules: ['academic'],
    testCategories: ['ukvi_selt'],
  });
  assert.deepEqual(
    secureAcademic[0]?.offerings.map((item) => item.label),
    ['IELTS UKVI Academic on computer', 'IELTS SELT Online AC'],
  );
  assert.equal(
    secureAcademic[0]?.parsedPriceFrom,
    390,
    'the contextual price should use only matching UKVI/SELT Academic rows',
  );

  const secureGeneralOnPaper = filterCentres([centre], {
    testModules: ['general_training'],
    testCategories: ['ukvi_selt'],
    deliveryModes: ['paper_based'],
  });
  assert.deepEqual(
    secureGeneralOnPaper[0]?.offerings.map((item) => item.label),
    ['IELTS UKVI General Training on paper'],
  );

  assert.equal(
    filterCentres([centre], {
      testModules: ['life_skills'],
      testCategories: ['standard'],
    }).length,
    0,
    'Life Skills belongs to UKVI/SELT, never Standard IELTS',
  );
});

test('writing on paper is distinct from traditional paper delivery', () => {
  const hybrid = offeringCentre('hybrid', [
    offering(
      'Academic Test - Computer, Writing on Paper',
      'academic',
      'paper_based',
      330,
    ),
    offering(
      'IELTS Academic on computer',
      'academic',
      'computer_delivered',
      350,
    ),
  ]);

  const writing = filterCentres([hybrid], {
    deliveryModes: ['writing_on_paper'],
  });
  assert.equal(writing.length, 1);
  assert.equal(writing[0]?.priceFromText, 'CAD 330');
  assert.equal(writing[0]?.parsedPriceFrom, 330);
  assert.deepEqual(
    writing[0]?.offerings.map((item) => item.label),
    ['Academic Test - Computer, Writing on Paper'],
  );

  const computer = filterCentres([hybrid], {
    deliveryModes: ['computer_delivered'],
  });
  assert.equal(computer.length, 1);
  assert.equal(computer[0]?.priceFromText, 'CAD 350');
  assert.equal(computer[0]?.parsedPriceFrom, 350);
  assert.deepEqual(
    computer[0]?.offerings.map((item) => item.label),
    ['IELTS Academic on computer'],
  );

  assert.equal(
    filterCentres([hybrid], { deliveryModes: ['paper_based'] }).length,
    0,
  );
});

test('ordinary-test defaults exclude Life Skills-only centres and their lower fees', () => {
  const ordinaryModules: TestModule[] = [
    'academic',
    'general_training',
    'other',
  ];
  const allCategories: TestCategory[] = ['standard', 'ukvi_selt'];
  const lifeOnly = offeringCentre('life-only', [
    offering('Life Skills A1', 'life_skills', 'computer_delivered', 180),
  ]);
  const mixed = offeringCentre('mixed', [
    offering('Life Skills A1', 'life_skills', 'computer_delivered', 180),
    offering('Academic Test', 'academic', 'computer_delivered', 330),
  ]);

  const results = filterCentres([lifeOnly, mixed], {
    testModules: ordinaryModules,
    testCategories: allCategories,
    deliveryModes: [
      'computer_delivered',
      'paper_based',
      'writing_on_paper',
    ],
  });
  assert.deepEqual(results.map((centre) => centre.id), ['mixed']);
  assert.deepEqual(results[0]?.offerings.map((item) => item.kind), ['academic']);
  assert.equal(results[0]?.priceFromText, 'CAD 330');
  assert.equal(results[0]?.parsedPriceFrom, 330);
  assert.equal(
    filterCentres([mixed], {
      testModules: ordinaryModules,
      testCategories: allCategories,
      maxPrice: 200,
    }).length,
    0,
    'the excluded Life Skills fee must not satisfy an Academic price filter',
  );
});

test('an explicitly empty offering selection matches no centres', () => {
  const centre = offeringCentre('academic', [
    offering('Academic Test', 'academic', 'computer_delivered', 330),
  ]);
  assert.equal(filterCentres([centre], { testKinds: [] }).length, 0);
  assert.equal(filterCentres([centre], { testModules: [] }).length, 0);
  assert.equal(filterCentres([centre], { testCategories: [] }).length, 0);
  assert.equal(filterCentres([centre], { deliveryModes: [] }).length, 0);
});

test('Life Skills never claims a delivery mode that the source did not publish', () => {
  const life = offeringCentre('life', [
    offering('Life Skills A1', 'life_skills', 'computer_delivered', 180),
  ]);
  assert.equal(
    filterCentres([life], {
      testKinds: ['life_skills'],
      deliveryModes: [
        'computer_delivered',
        'paper_based',
        'writing_on_paper',
      ],
    }).length,
    1,
    'all delivery choices means no delivery restriction',
  );
  assert.equal(
    filterCentres([life], {
      testKinds: ['life_skills'],
      deliveryModes: ['computer_delivered'],
    }).length,
    0,
    'the stored fallback is not source-confirmed computer delivery',
  );
});

test('operator facets apply other filters while ignoring operator selection', () => {
  const centres = [
    operatorCentre('bc-ca', 'British Council', 'CA', 300),
    operatorCentre('idp-ca', 'IDP', 'CA', 400),
    operatorCentre('usa-us', 'IELTS USA', 'US', 200),
  ];

  assert.deepEqual(
    operatorFacets(centres, { country: 'CA', operators: ['IDP'] }),
    [
      { operator: 'British Council', count: 1 },
      { operator: 'IDP', count: 1 },
      { operator: 'IELTS USA', count: 0 },
    ],
  );
  assert.deepEqual(
    operatorFacets(centres, { country: 'CA', maxPrice: 350 }),
    [
      { operator: 'British Council', count: 1 },
      { operator: 'IDP', count: 0 },
      { operator: 'IELTS USA', count: 0 },
    ],
  );
});

test('operator facets apply the active One Skill Retake filter', () => {
  const britishCouncil = operatorCentre('bc-osr', 'British Council', 'CA', 300);
  britishCouncil.offersOneSkillRetake = true;
  const idp = operatorCentre('idp-no-osr', 'IDP', 'CA', 400);
  idp.offersOneSkillRetake = false;

  assert.deepEqual(operatorFacets([britishCouncil, idp], { oneSkillRetake: true }), [
    { operator: 'British Council', count: 1 },
    { operator: 'IDP', count: 0 },
  ]);
});

test('price facet currency comes from the operator-neutral result set', () => {
  const centres = [
    operatorCentre('bc-ro', 'British Council', 'RO', 1100, 'RON'),
    operatorCentre('idp-ro', 'IDP', 'RO', 250, 'EUR'),
  ];

  assert.deepEqual(
    priceFilterCurrencies(centres, {
      country: 'RO',
      operators: ['British Council'],
      maxPrice: 1100,
    }),
    ['EUR', 'RON'],
    'a British Council selection must not expose a RON slider while IDP alternatives use EUR',
  );
  assert.equal(
    priceFilterRange(centres, {
      country: 'RO',
      operators: ['British Council'],
      maxPrice: 1100,
    }),
    null,
  );
});

test('computePriceRange chooses tight, evenly stepped bounds across currency scales', () => {
  const cad = computePriceRange('CAD', [330, 359, 431.55]);
  assert.deepEqual(cad, {
    currency: 'CAD',
    rawMin: 330,
    rawMax: 431.55,
    min: 330,
    max: 435,
    step: 5,
  });

  const kwd = computePriceRange('KWD', [106, 110]);
  assert.deepEqual(kwd, {
    currency: 'KWD',
    rawMin: 106,
    rawMax: 110,
    min: 106,
    max: 110,
    step: 1,
  });

  const vnd = computePriceRange('VND', [4414000, 4664000]);
  assert.deepEqual(vnd, {
    currency: 'VND',
    rawMin: 4414000,
    rawMax: 4664000,
    min: 4420000,
    max: 4670000,
    step: 10000,
  });

  const single = computePriceRange('EUR', [286, 286]);
  assert.deepEqual(single, {
    currency: 'EUR',
    rawMin: 286,
    rawMax: 286,
    min: 286,
    max: 286,
    step: 0,
  });

  const subUnit = computePriceRange('CAD', [359.1, 359.9]);
  assert.ok(subUnit);
  assert.ok(subUnit.step > 0 && subUnit.step < 1);
  assert.ok(subUnit.min >= 359.1 && subUnit.max >= 359.9 && subUnit.min < subUnit.max);
});

test('priceFilterRange stays operator-neutral across operator toggles', () => {
  const centres = [
    operatorCentre('bc-ca', 'British Council', 'CA', 431.55, 'CAD'),
    operatorCentre('idp-ca', 'IDP', 'CA', 330, 'CAD'),
  ];

  const range = priceFilterRange(centres, {
    country: 'CA',
    operators: ['IDP'],
    maxPrice: 350,
  });
  assert.deepEqual(range, {
    currency: 'CAD',
    rawMin: 330,
    rawMax: 431.55,
    min: 330,
    max: 435,
    step: 5,
  });
});

test('One Skill Retake filter requires explicit official-source evidence', () => {
  const osr = offeringCentre('osr', [
    offering('Academic Test', 'academic', 'computer_delivered', 330),
  ]);
  osr.offersOneSkillRetake = true;
  const unmarked = offeringCentre('unmarked', [
    offering('Academic Test', 'academic', 'computer_delivered', 330),
  ]);
  unmarked.offersOneSkillRetake = false;

  assert.deepEqual(
    filterCentres([osr, unmarked], { oneSkillRetake: true }).map((centre) => centre.id),
    ['osr'],
  );
});

test('an OSR-only venue bypasses ordinary offering and price filters only for OSR', () => {
  const osrOnly = offeringCentre('osr-only', [
    offering('Life Skills A1', 'life_skills', 'computer_delivered', 180),
  ]);
  osrOnly.offerings = [];
  osrOnly.formats = [];
  osrOnly.priceFromText = null;
  osrOnly.parsedPriceFrom = null;
  osrOnly.parsedCurrency = null;
  osrOnly.offersOneSkillRetake = true;
  osrOnly.oneSkillRetakeOnly = true;

  const ordinaryFilters = {
    testModules: ['academic', 'general_training'] as TestModule[],
    testCategories: ['standard', 'ukvi_selt'] as TestCategory[],
    deliveryModes: ['computer_delivered'] as OfferingDeliveryMode[],
    maxPrice: 100,
  };
  assert.equal(filterCentres([osrOnly], ordinaryFilters).length, 0);
  assert.deepEqual(
    filterCentres([osrOnly], {
      ...ordinaryFilters,
      oneSkillRetake: true,
    }).map((centre) => centre.id),
    ['osr-only'],
  );
});

function offering(
  label: string,
  kind: TestKind,
  format: TestOffering['format'],
  price: number,
  currency = 'CAD',
): TestOffering {
  return {
    label,
    kind,
    format,
    priceText: `${currency} ${price}`,
    parsedCurrency: currency,
    parsedPrice: price,
    priceParseStatus: 'verified',
  };
}

function offeringCentre(id: string, offerings: TestOffering[]): Centre {
  const cheapest = [...offerings].sort(
    (left, right) => (left.parsedPrice ?? Infinity) - (right.parsedPrice ?? Infinity),
  )[0]!;
  return {
    id,
    name: id,
    operator: 'IDP',
    address: {
      raw: '1 Test Street, Toronto',
      lines: ['1 Test Street', 'Toronto'],
      city: 'Toronto',
      region: 'ON',
      postcode: 'M5V 1A1',
      country: 'CA',
    },
    formats: [...new Set(offerings.map((item) => item.format))],
    offerings,
    priceFromText: cheapest.priceText,
    parsedPriceFrom: cheapest.parsedPrice,
    parsedCurrency: cheapest.parsedCurrency,
    isPublishable: true,
  } as Centre;
}

function operatorCentre(
  id: string,
  operator: Operator,
  country: string,
  price: number,
  currency = 'CAD',
): Centre {
  const centre = offeringCentre(id, [
    offering('Academic Test', 'academic', 'computer_delivered', price, currency),
  ]);
  return {
    ...centre,
    operator,
    address: { ...centre.address, country },
  };
}
