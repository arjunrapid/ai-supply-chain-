'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeCouple, downSyndromeRisk } = require('../src/compat');

const TODAY = new Date('2026-12-11T12:00:00Z');

function report(over = {}) {
  return {
    testDate: '2026-11-20',
    bloodType: 'O',
    rh: 'positive',
    karyotype: 'normal',
    carrier: {},
    sti: {},
    stiTestDate: '2026-11-20',
    ...over
  };
}

function person(over = {}) {
  return { alias: 'P', sex: 'female', age: 30, shareSti: true, shareFull: false, report: report(), ...over };
}

function couple(aOver = {}, bOver = {}) {
  const a = person({ alias: 'Ava', sex: 'female', ...aOver });
  const b = person({ alias: 'Ben', sex: 'male', ...bOver });
  return analyzeCouple({ a, b, today: TODAY });
}

const find = (res, pred) => res.findings.find(pred);

test('both carriers of the same recessive gene -> high finding, 25% affected, verdict counsel', () => {
  const res = couple(
    { report: report({ carrier: { cf: 'carrier' } }) },
    { report: report({ carrier: { cf: 'carrier' } }) }
  );
  const f = find(res, x => x.id === 'ar-CFTR');
  assert.ok(f, 'expected a CFTR finding');
  assert.equal(f.level, 'high');
  assert.equal(f.risk.affected, 0.25);
  assert.equal(f.risk.carrier, 0.5);
  assert.equal(res.verdict, 'counsel');
});

test('sickle cell carrier x beta-thalassemia carrier match on the shared HBB gene', () => {
  const res = couple(
    { report: report({ carrier: { scd: 'carrier' } }) },
    { report: report({ carrier: { bthal: 'carrier' } }) }
  );
  const f = find(res, x => x.id === 'ar-HBB');
  assert.ok(f);
  assert.equal(f.level, 'high');
  assert.equal(f.risk.affected, 0.25);
  assert.match(f.title, /Sickle cell disease/);
  assert.match(f.title, /Beta-thalassemia/);
});

test('carrier x confirmed negative is not a shared risk', () => {
  const res = couple(
    { report: report({ carrier: { cf: 'carrier' }, karyotype: 'normal' }) },
    { report: report({ carrier: { cf: 'negative' } }) }
  );
  assert.equal(find(res, x => x.id === 'ar-CFTR'), undefined);
  assert.equal(res.verdict, 'clear');
});

test('carrier x partner not tested for that gene -> moderate coverage gap', () => {
  const res = couple(
    { report: report({ carrier: { tay: 'carrier' } }) },
    { report: report({ carrier: {} }) }
  );
  const f = find(res, x => x.id === 'gap-HEXA');
  assert.ok(f);
  assert.equal(f.level, 'moderate');
  assert.match(f.detail, /Ben/);
  assert.equal(res.verdict, 'review');
});

test('affected x carrier -> 50% affected', () => {
  const res = couple(
    { report: report({ carrier: { pku: 'affected' } }) },
    { report: report({ carrier: { pku: 'carrier' } }) }
  );
  assert.equal(find(res, x => x.id === 'ar-PAH').risk.affected, 0.5);
});

test('female X-linked carrier is flagged whatever the partner carries', () => {
  const res = couple({ report: report({ carrier: { fragx: 'carrier' } }) }, {});
  const f = find(res, x => x.id === 'xl-fragx');
  assert.ok(f);
  assert.equal(f.level, 'high');
  assert.equal(f.risk.sonsAffected, 0.5);
});

test('affected father with an X-linked condition -> daughters are carriers (info)', () => {
  const res = couple({}, { report: report({ carrier: { hemA: 'affected' } }) });
  const f = find(res, x => x.id === 'xl-hemA');
  assert.ok(f);
  assert.equal(f.level, 'info');
  assert.match(f.detail, /daughters/i);
});

test('Rh-negative mother with Rh-positive partner -> moderate, mentions Rh immune globulin', () => {
  const res = couple({ report: report({ rh: 'negative' }) }, { report: report({ rh: 'positive' }) });
  const f = find(res, x => x.id === 'rh');
  assert.ok(f);
  assert.equal(f.level, 'moderate');
  assert.match(f.nextSteps.join(' '), /RhoGAM|immune globulin/i);
});

test('Rh-negative father with Rh-positive mother is not a pregnancy issue', () => {
  const res = couple({ report: report({ rh: 'positive' }) }, { report: report({ rh: 'negative' }) });
  assert.equal(find(res, x => x.id === 'rh'), undefined);
});

test('Robertsonian translocation involving chr 21 in the mother -> high chromosomal finding', () => {
  const res = couple({ report: report({ karyotype: 'rob_21' }) }, {});
  const f = find(res, x => x.id === 'karyo-Ava');
  assert.ok(f);
  assert.equal(f.level, 'high');
  assert.match(f.detail, /Down syndrome/);
});

test('Robertsonian translocation in the father -> moderate', () => {
  const res = couple({}, { report: report({ karyotype: 'rob_21' }) });
  assert.equal(find(res, x => x.id === 'karyo-Ben').level, 'moderate');
});

test('maternal-age Down syndrome risk is explained as age-related, not inherited', () => {
  const res = couple({ age: 36 }, {});
  const f = find(res, x => x.id === 'ds-age');
  assert.ok(f);
  assert.equal(f.level, 'moderate');
  assert.match(f.detail, /1 in 294/);
  assert.match(f.detail, /not inherited/i);
  const young = couple({ age: 30 }, {});
  assert.equal(find(young, x => x.id === 'ds-age').level, 'info');
});

test('downSyndromeRisk interpolates between table ages and clamps at the ends', () => {
  assert.equal(downSyndromeRisk(35), 385);
  assert.equal(downSyndromeRisk(18), 1667);
  assert.equal(downSyndromeRisk(52), 11);
  const r = downSyndromeRisk(22);
  assert.ok(r < 1667 && r > 1250);
});

test('positive curable STI shared by partner -> high sexual-health finding', () => {
  const res = couple({}, { report: report({ sti: { chlamydia: 'positive', hiv: 'negative' } }) });
  const f = find(res, x => x.id === 'sti-Ben-chlamydia');
  assert.ok(f);
  assert.equal(f.level, 'high');
  assert.equal(res.verdict, 'counsel');
});

test('STI results are hidden when that partner did not consent to share them', () => {
  const res = couple({}, { shareSti: false, report: report({ sti: { chlamydia: 'positive' } }) });
  assert.equal(find(res, x => x.id === 'sti-Ben-chlamydia'), undefined);
  assert.ok(res.notes.some(n => /Ben chose not to share STI/.test(n)));
});

test('both shared STI panels negative -> reassuring info finding', () => {
  const clean = report({ sti: { hiv: 'negative', syphilis: 'negative', chlamydia: 'negative' } });
  const res = couple({ report: clean }, { report: clean });
  const f = find(res, x => x.id === 'sti-clear');
  assert.ok(f);
  assert.equal(f.level, 'info');
  // Not shown when one partner keeps STI results private, or when anyone is positive.
  assert.equal(find(couple({ report: clean }, { shareSti: false, report: clean }), x => x.id === 'sti-clear'), undefined);
  const pos = report({ sti: { hiv: 'negative', chlamydia: 'positive' } });
  assert.equal(find(couple({ report: clean }, { report: pos }), x => x.id === 'sti-clear'), undefined);
});

test('STI test older than 90 days triggers a retest suggestion', () => {
  const res = couple({ report: report({ stiTestDate: '2026-05-01', sti: { hiv: 'negative', syphilis: 'negative' } }) }, {});
  const f = find(res, x => x.id === 'sti-stale-Ava');
  assert.ok(f);
  assert.equal(f.level, 'info');
});

test('same-sex couples get no combined-offspring genetics, with an explanatory note', () => {
  const res = analyzeCouple({
    a: person({ alias: 'Ava', sex: 'female', report: report({ carrier: { cf: 'carrier' } }) }),
    b: person({ alias: 'Cleo', sex: 'female', report: report({ carrier: { cf: 'carrier' } }) }),
    today: TODAY
  });
  assert.equal(res.biological, false);
  assert.equal(find(res, x => x.id === 'ar-CFTR'), undefined);
  assert.ok(res.notes.some(n => /donor/i.test(n)));
  assert.ok(find(res, x => x.id === 'donor-Ava-cf'));
});

test('missing report -> incomplete verdict', () => {
  const res = analyzeCouple({ a: person({ report: null }), b: person({ sex: 'male' }), today: TODAY });
  assert.equal(res.verdict, 'incomplete');
});

test('coverage counts genes both partners were screened for', () => {
  const res = couple(
    { report: report({ carrier: { cf: 'negative', sma: 'negative', tay: 'negative' } }) },
    { report: report({ carrier: { cf: 'negative', sma: 'negative' } }) }
  );
  assert.equal(res.coverage.bothScreened, 2);
  assert.ok(res.coverage.total >= 14);
});

test('findings are sorted high -> moderate -> info', () => {
  const res = couple(
    { age: 31, report: report({ rh: 'negative', carrier: { cf: 'carrier' } }) },
    { report: report({ rh: 'positive', carrier: { cf: 'carrier' } }) }
  );
  const order = { high: 0, moderate: 1, info: 2 };
  for (let i = 1; i < res.findings.length; i++) {
    assert.ok(order[res.findings[i - 1].level] <= order[res.findings[i].level]);
  }
});
