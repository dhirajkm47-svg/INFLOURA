import {
  PositiveIntegerSchema,
  VideoBeatSchema,
  CarouselSlideSchema,
} from './content-generation/index.js';

/**
 * Step 42 Verification Test Suite
 * Validates Scoped Positive Integer Schema behavior for beatNumber and slideNumber.
 */
export async function runStep42Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 14;

  // -------------------------------------------------------------
  // Test 1: Valid numeric numbers (1, 2, 42)
  // -------------------------------------------------------------
  const res1a = PositiveIntegerSchema.parse(1);
  const res1b = PositiveIntegerSchema.parse(2);
  const res1c = PositiveIntegerSchema.parse(42);
  if (res1a !== 1 || typeof res1a !== 'number' || res1b !== 2 || res1c !== 42) {
    throw new Error('Test 1 failed: Raw numeric positive integers not accepted properly');
  }
  passed++;
  console.log('✓ Test 1 Passed: Raw positive integers are accepted and preserved as numbers');

  // -------------------------------------------------------------
  // Test 2: Valid numeric strings ("1", "2", "42")
  // -------------------------------------------------------------
  const res2a = PositiveIntegerSchema.parse('1');
  const res2b = PositiveIntegerSchema.parse('2');
  const res2c = PositiveIntegerSchema.parse('42');
  if (res2a !== 1 || typeof res2a !== 'number' || res2b !== 2 || typeof res2b !== 'number' || res2c !== 42) {
    throw new Error('Test 2 failed: Numeric digit strings not coerced to numbers properly');
  }
  passed++;
  console.log('✓ Test 2 Passed: Numeric digit strings ("1", "2") are safely converted to numbers');

  // -------------------------------------------------------------
  // Test 3: Numeric strings with surrounding whitespace (" 2 ", "\t3\n")
  // -------------------------------------------------------------
  const res3a = PositiveIntegerSchema.parse(' 2 ');
  const res3b = PositiveIntegerSchema.parse('\t3\n');
  if (res3a !== 2 || typeof res3a !== 'number' || res3b !== 3 || typeof res3b !== 'number') {
    throw new Error('Test 3 failed: Numeric strings with whitespace not parsed properly');
  }
  passed++;
  console.log('✓ Test 3 Passed: Whitespace-padded numeric strings are cleanly trimmed and converted');

  // -------------------------------------------------------------
  // Test 4: Rejection of booleans (true, false)
  // -------------------------------------------------------------
  let trueCaught = false;
  let falseCaught = false;
  try {
    PositiveIntegerSchema.parse(true);
  } catch {
    trueCaught = true;
  }
  try {
    PositiveIntegerSchema.parse(false);
  } catch {
    falseCaught = true;
  }
  if (!trueCaught || !falseCaught) {
    throw new Error('Test 4 failed: Booleans were not rejected');
  }
  passed++;
  console.log('✓ Test 4 Passed: Booleans (true, false) are strictly rejected (no Number(true) coercion hazard)');

  // -------------------------------------------------------------
  // Test 5: Rejection of floats (1.5, "1.5")
  // -------------------------------------------------------------
  let numFloatCaught = false;
  let strFloatCaught = false;
  try {
    PositiveIntegerSchema.parse(1.5);
  } catch {
    numFloatCaught = true;
  }
  try {
    PositiveIntegerSchema.parse('1.5');
  } catch {
    strFloatCaught = true;
  }
  if (!numFloatCaught || !strFloatCaught) {
    throw new Error('Test 5 failed: Decimal floats were not rejected');
  }
  passed++;
  console.log('✓ Test 5 Passed: Decimal float numbers and strings are rejected');

  // -------------------------------------------------------------
  // Test 6: Rejection of zero (0, "0")
  // -------------------------------------------------------------
  let numZeroCaught = false;
  let strZeroCaught = false;
  try {
    PositiveIntegerSchema.parse(0);
  } catch {
    numZeroCaught = true;
  }
  try {
    PositiveIntegerSchema.parse('0');
  } catch {
    strZeroCaught = true;
  }
  if (!numZeroCaught || !strZeroCaught) {
    throw new Error('Test 6 failed: Zero was not rejected');
  }
  passed++;
  console.log('✓ Test 6 Passed: Zero (0, "0") is rejected as non-positive');

  // -------------------------------------------------------------
  // Test 7: Rejection of negative numbers (-1, "-1", "-5")
  // -------------------------------------------------------------
  let numNegCaught = false;
  let strNegCaught = false;
  try {
    PositiveIntegerSchema.parse(-1);
  } catch {
    numNegCaught = true;
  }
  try {
    PositiveIntegerSchema.parse('-5');
  } catch {
    strNegCaught = true;
  }
  if (!numNegCaught || !strNegCaught) {
    throw new Error('Test 7 failed: Negative numbers were not rejected');
  }
  passed++;
  console.log('✓ Test 7 Passed: Negative numbers (-1, "-5") are rejected');

  // -------------------------------------------------------------
  // Test 8: Rejection of empty and whitespace-only strings ("", "   ")
  // -------------------------------------------------------------
  let emptyCaught = false;
  let wsCaught = false;
  try {
    PositiveIntegerSchema.parse('');
  } catch {
    emptyCaught = true;
  }
  try {
    PositiveIntegerSchema.parse('   ');
  } catch {
    wsCaught = true;
  }
  if (!emptyCaught || !wsCaught) {
    throw new Error('Test 8 failed: Empty or whitespace strings were not rejected');
  }
  passed++;
  console.log('✓ Test 8 Passed: Empty and whitespace-only strings are rejected');

  // -------------------------------------------------------------
  // Test 9: Rejection of null, undefined, arrays, objects, and textual strings
  // -------------------------------------------------------------
  let nullCaught = false;
  let undefCaught = false;
  let arrayCaught = false;
  let objCaught = false;
  let textCaught = false;

  try { PositiveIntegerSchema.parse(null); } catch { nullCaught = true; }
  try { PositiveIntegerSchema.parse(undefined); } catch { undefCaught = true; }
  try { PositiveIntegerSchema.parse(['1']); } catch { arrayCaught = true; }
  try { PositiveIntegerSchema.parse({ val: 1 }); } catch { objCaught = true; }
  try { PositiveIntegerSchema.parse('Beat 1'); } catch { textCaught = true; }

  if (!nullCaught || !undefCaught || !arrayCaught || !objCaught || !textCaught) {
    throw new Error('Test 9 failed: Non-primitive or textual inputs were not rejected');
  }
  passed++;
  console.log('✓ Test 9 Passed: Null, undefined, arrays, objects, and arbitrary text are rejected');

  // -------------------------------------------------------------
  // Test 10: VideoBeatSchema parses stringified beatNumber into actual number
  // -------------------------------------------------------------
  const parsedBeat = VideoBeatSchema.parse({
    beatNumber: ' 2 ',
    timestampSeconds: '0-5s',
    spokenScript: 'Spoken text',
    visualDirection: 'Visual cue',
  });
  if (parsedBeat.beatNumber !== 2 || typeof parsedBeat.beatNumber !== 'number') {
    throw new Error('Test 10 failed: VideoBeatSchema did not coerce beatNumber to number');
  }
  passed++;
  console.log('✓ Test 10 Passed: VideoBeatSchema parses stringified beatNumber into typed number');

  // -------------------------------------------------------------
  // Test 11: CarouselSlideSchema parses stringified slideNumber into actual number
  // -------------------------------------------------------------
  const parsedSlide = CarouselSlideSchema.parse({
    slideNumber: '3',
    headline: 'Slide headline',
    bodyPoints: ['Point 1'],
    visualLayoutNote: 'Layout note',
    slideType: 'TACTIC',
  });
  if (parsedSlide.slideNumber !== 3 || typeof parsedSlide.slideNumber !== 'number') {
    throw new Error('Test 11 failed: CarouselSlideSchema did not coerce slideNumber to number');
  }
  passed++;
  console.log('✓ Test 11 Passed: CarouselSlideSchema parses stringified slideNumber into typed number');

  // -------------------------------------------------------------
  // Test 12: VideoBeatSchema rejects invalid beatNumber (e.g. "0", boolean true, "Beat 1")
  // -------------------------------------------------------------
  let invalidBeatCaught = false;
  try {
    VideoBeatSchema.parse({
      beatNumber: true,
      timestampSeconds: '0-5s',
      spokenScript: 'Spoken text',
      visualDirection: 'Visual cue',
    });
  } catch {
    invalidBeatCaught = true;
  }
  if (!invalidBeatCaught) {
    throw new Error('Test 12 failed: VideoBeatSchema accepted boolean beatNumber');
  }
  passed++;
  console.log('✓ Test 12 Passed: VideoBeatSchema rejects invalid beatNumber inputs');

  // -------------------------------------------------------------
  // Test 13: VideoBeatSchema still requires all mandatory fields (e.g. spokenScript)
  // -------------------------------------------------------------
  let missingFieldCaught = false;
  try {
    VideoBeatSchema.parse({
      beatNumber: 1,
      timestampSeconds: '0-5s',
      // missing spokenScript & visualDirection
    });
  } catch {
    missingFieldCaught = true;
  }
  if (!missingFieldCaught) {
    throw new Error('Test 13 failed: VideoBeatSchema did not reject missing mandatory fields');
  }
  passed++;
  console.log('✓ Test 13 Passed: VideoBeatSchema still strictly enforces all mandatory fields');

  // -------------------------------------------------------------
  // Test 14: CarouselSlideSchema still enforces slideType enum validation
  // -------------------------------------------------------------
  let invalidEnumCaught = false;
  try {
    CarouselSlideSchema.parse({
      slideNumber: 1,
      headline: 'Headline',
      bodyPoints: ['Point'],
      visualLayoutNote: 'Note',
      slideType: 'INVALID_ENUM',
    });
  } catch {
    invalidEnumCaught = true;
  }
  if (!invalidEnumCaught) {
    throw new Error('Test 14 failed: CarouselSlideSchema did not reject invalid slideType enum');
  }
  passed++;
  console.log('✓ Test 14 Passed: CarouselSlideSchema still strictly enforces enum constraints');

  return { passed, total };
}

// Run if executed directly
if (process.argv[1]?.includes('test-step42-positive-integer-schema')) {
  runStep42Tests()
    .then(({ passed, total }) => {
      console.log(`\n========================================`);
      console.log(`Step 42 Verification Summary: ${passed}/${total} tests passed.`);
      console.log(`========================================\n`);
      if (passed !== total) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Test suite execution failed:', err);
      process.exit(1);
    });
}
