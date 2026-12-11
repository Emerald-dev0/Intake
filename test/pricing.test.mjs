import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_CATALOG, formatUsd, proPriceComparison } from '../src/shared/plans.ts';

test('shared public plan metadata describes the published Free and Pro prices accurately', () => {
  assert.equal(PLAN_CATALOG.free.prices, null);
  assert.deepEqual(PLAN_CATALOG.pro.prices, { month: 799, year: 6900 });
  assert.deepEqual(proPriceComparison(), {
    monthlyCents: 799, annualCents: 6900, monthlyEquivalentCents: 575,
    monthlyBilledAnnualTotalCents: 9588, annualSavingsCents: 2688, annualSavingsPercent: 28.0,
  });
  assert.deepEqual([799, 6900, 2688].map(formatUsd), ['$7.99', '$69.00', '$26.88']);
});
