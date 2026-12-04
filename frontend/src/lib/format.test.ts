// Run with: node --test src/lib/format.test.ts   (Node >= 22.6 strips TS types natively)
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCompact, formatINR, paiseToInput, parseRupeesToPaise, pct } from "./format.ts";

test("parseRupeesToPaise handles Indian inputs without floating point", () => {
  assert.equal(parseRupeesToPaise("35000"), 3_500_000);
  assert.equal(parseRupeesToPaise("35,000"), 3_500_000);
  assert.equal(parseRupeesToPaise("₹ 1,23,456.78"), 12_345_678);
  assert.equal(parseRupeesToPaise("3.5 lakh"), 35_000_000);
  assert.equal(parseRupeesToPaise("12 lakhs"), 120_000_000);
  assert.equal(parseRupeesToPaise("2cr"), 2_000_000_000);
  assert.equal(parseRupeesToPaise("45k"), 4_500_000);
  assert.equal(parseRupeesToPaise("0.1"), 10);
  assert.equal(parseRupeesToPaise("0.29"), 29); // 0.29 * 100 = 28.999… in floats
  assert.equal(parseRupeesToPaise("1.005"), null); // sub-paise precision rejected
  assert.equal(parseRupeesToPaise("abc"), null);
  assert.equal(parseRupeesToPaise(""), null);
});

test("formatINR uses Indian digit grouping", () => {
  assert.equal(formatINR(12_345_678), "₹1,23,456.78");
  assert.equal(formatINR(3_500_000), "₹35,000");
  assert.equal(formatINR(-50_000), "−₹500");
  assert.equal(formatINR(null), "—");
});

test("formatCompact uses lakh/crore", () => {
  assert.equal(formatCompact(28_000_000), "₹2.8L");
  assert.equal(formatCompact(1_200_000_000), "₹1.2Cr");
  assert.equal(formatCompact(4_500_000), "₹45K");
});

test("round trips and percentages", () => {
  assert.equal(paiseToInput(3_500_050), "35000.50");
  assert.equal(parseRupeesToPaise(paiseToInput(3_500_050)), 3_500_050);
  assert.equal(pct(2800), "28%");
  assert.equal(pct(9333), "93.3%");
});
