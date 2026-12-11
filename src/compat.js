'use strict';
/**
 * Couple compatibility engine. Pure functions: no database, no I/O.
 *
 * analyzeCouple({ a, b, today }) where a/b = {
 *   alias, sex ('female'|'male'|'intersex'|...), age (years),
 *   shareSti (bool), shareFull (bool),
 *   report: { rh, bloodType, karyotype, carrier: {conditionId: status}, sti: {stiId: status}, stiTestDate }
 * }
 *
 * Returns { verdict, headline, summary, biological, findings[], coverage, notes[] }.
 * Each finding = { id, category, level: 'high'|'moderate'|'info', title, detail, risk, nextSteps[], specialist }.
 */
const { CONDITIONS, STIS, DOWN_SYNDROME_BY_AGE } = require('./catalog');

const LEVEL_ORDER = { high: 0, moderate: 1, info: 2 };
const POSITIVE = new Set(['carrier', 'affected']);
const STI_STALE_DAYS = 90;

const GENES = [...new Set(CONDITIONS.map(c => c.gene))];

/** Approximate Down syndrome risk at delivery, as "1 in N", for a given maternal age. */
function downSyndromeRisk(age) {
  const t = DOWN_SYNDROME_BY_AGE;
  if (age <= t[0][0]) return t[0][1];
  if (age >= t[t.length - 1][0]) return t[t.length - 1][1];
  for (let i = 1; i < t.length; i++) {
    const [a1, n1] = t[i - 1];
    const [a2, n2] = t[i];
    if (age === a2) return n2;
    if (age > a1 && age < a2) {
      const f = (age - a1) / (a2 - a1);
      return Math.round(Math.exp(Math.log(n1) + f * (Math.log(n2) - Math.log(n1))));
    }
  }
  return t[t.length - 1][1];
}

function pct(x) { return `${Math.round(x * 100)}%`; }

function geneStatus(report, gene) {
  // All catalog conditions on this gene, with the person's status for each.
  const conds = CONDITIONS.filter(c => c.gene === gene && c.inheritance === 'AR');
  const carrier = (report && report.carrier) || {};
  const positives = conds.filter(c => POSITIVE.has(carrier[c.id]));
  const tested = conds.some(c => carrier[c.id] && carrier[c.id] !== 'not_tested');
  const affected = positives.some(c => carrier[c.id] === 'affected');
  return { conds, positives, tested, affected };
}

function arFindings(a, b) {
  const out = [];
  for (const gene of GENES) {
    const sa = geneStatus(a.report, gene);
    const sb = geneStatus(b.report, gene);
    if (!sa.conds.length) continue;

    if (sa.positives.length && sb.positives.length) {
      const names = [...new Set([...sa.positives, ...sb.positives].map(c => c.name))];
      let affected, carrier;
      if (sa.affected && sb.affected) { affected = 1; carrier = 0; }
      else if (sa.affected || sb.affected) { affected = 0.5; carrier = 0.5; }
      else { affected = 0.25; carrier = 0.5; }
      const compound = names.length > 1
        ? ` Because you carry different variants in the same gene, a child who inherits both could have a combined form (for example, sickle-beta thalassemia).`
        : '';
      out.push({
        id: `ar-${gene}`,
        category: 'genetic',
        level: 'high',
        title: `${names.join(' / ')} (${gene})`,
        detail: `${a.alias} and ${b.alias} both carry a variant in the ${gene} gene. In each pregnancy there is a ${pct(affected)} chance the child is affected` +
          (carrier ? `, a ${pct(carrier)} chance the child is a healthy carrier` : '') +
          `.${compound} This is common, and couples in this situation have many paths to a healthy family.`,
        risk: { affected, carrier },
        nextSteps: [
          'Book a genetic counseling session together to confirm the exact variants.',
          'Ask about IVF with preimplantation genetic testing (PGT-M) to select unaffected embryos.',
          'In a pregnancy, CVS (10–13 weeks) or amniocentesis (15–20 weeks) can diagnose the condition.',
          'Donor egg or sperm and adoption are other options to discuss.'
        ],
        specialist: 'Genetic counselor & reproductive endocrinologist'
      });
      continue;
    }

    const [pos, other, posS, otherS] = sa.positives.length ? [a, b, sa, sb] : [b, a, sb, sa];
    if (posS.positives.length && !otherS.tested) {
      out.push({
        id: `gap-${gene}`,
        category: 'coverage',
        level: 'moderate',
        title: `${other.alias} hasn't been screened for ${gene}`,
        detail: `${pos.alias} carries a variant linked to ${posS.positives.map(c => c.name).join(' / ')}. ` +
          `${other.alias}'s report doesn't include ${gene}, so we can't yet tell whether you share this risk. ` +
          `If ${other.alias} is also a carrier, each pregnancy would have a 25% chance of an affected child.`,
        risk: null,
        nextSteps: [
          `${other.alias} can get carrier screening that includes ${gene} — usually one blood or saliva sample.`,
          'Upload the new result to Entwine and this analysis updates automatically.'
        ],
        specialist: 'Genetic counselor'
      });
    }
  }
  return out;
}

const XL_LEVEL = { fragx: 'high', dmd: 'high', hemA: 'high', g6pd: 'moderate' };

function xlFindings(mother, father) {
  const out = [];
  for (const c of CONDITIONS.filter(x => x.inheritance === 'XL')) {
    const m = mother.report.carrier?.[c.id];
    const f = father.report.carrier?.[c.id];
    const fPos = POSITIVE.has(f);
    if (POSITIVE.has(m)) {
      const sons = m === 'affected' ? 1 : 0.5;
      const daughtersAffected = fPos ? (m === 'affected' ? 1 : 0.5) : 0;
      const steps = ['Genetic counseling to review the exact variant and family history.'];
      if (c.id === 'fragx') steps.push('Ask for the FMR1 repeat size — it sets the chance of expansion to a full mutation.');
      steps.push('IVF with PGT-M, or prenatal diagnostic testing, can check a pregnancy.');
      out.push({
        id: `xl-${c.id}`,
        category: 'genetic',
        level: XL_LEVEL[c.id] || 'moderate',
        title: `${c.name} (${c.gene}, X-linked)`,
        detail: `${mother.alias} ${m === 'affected' ? 'has' : 'carries'} an X-linked variant. ` +
          `In each pregnancy, a son has a ${pct(sons)} chance of being affected` +
          (daughtersAffected ? ` and, because ${father.alias} also has the variant, a daughter has a ${pct(daughtersAffected)} chance of being affected.`
            : ` and a daughter has a ${pct(m === 'affected' ? 1 : 0.5)} chance of being a carrier. This does not depend on ${father.alias}'s genes.`),
        risk: { sonsAffected: sons, daughtersAffected, daughtersCarrier: daughtersAffected ? 0 : (m === 'affected' ? 1 : 0.5) },
        nextSteps: steps,
        specialist: 'Genetic counselor'
      });
    } else if (fPos) {
      out.push({
        id: `xl-${c.id}`,
        category: 'genetic',
        level: 'info',
        title: `${c.name} (${c.gene}, X-linked) — passed only to daughters`,
        detail: `${father.alias} has an X-linked variant. All daughters will inherit it (usually as healthy carriers); sons will not inherit it from him. ` +
          `Daughters may want carrier screening as adults.`,
        risk: { sonsAffected: 0, daughtersCarrier: 1 },
        nextSteps: ['Mention it to your OB and, later, to your daughters\' doctors.'],
        specialist: 'Genetic counselor'
      });
    }
  }
  return out;
}

function rhFindings(mother, father) {
  const m = mother.report.rh;
  const f = father.report.rh;
  if (m === 'negative' && f === 'positive') {
    return [{
      id: 'rh',
      category: 'pregnancy',
      level: 'moderate',
      title: 'Rh factor difference',
      detail: `${mother.alias} is Rh-negative and ${father.alias} is Rh-positive, so a baby may be Rh-positive. Without treatment, ` +
        `${mother.alias}'s body could make antibodies that affect a later pregnancy. This is routine and almost entirely preventable.`,
      risk: null,
      nextSteps: [
        'Tell your OB about the Rh difference at the first prenatal visit.',
        'An Rh immune globulin injection (RhoGAM) around 28 weeks and after delivery prevents the problem in almost all cases.'
      ],
      specialist: 'Obstetrician'
    }];
  }
  if (m === 'negative' && !f) {
    return [{
      id: 'rh-unknown', category: 'pregnancy', level: 'info',
      title: `${father.alias}'s Rh factor is unknown`,
      detail: `${mother.alias} is Rh-negative. Knowing ${father.alias}'s Rh factor tells you whether Rh immune globulin will be needed in pregnancy.`,
      risk: null, nextSteps: ['A blood type & Rh test costs little and takes a day or two.'], specialist: 'Primary care'
    }];
  }
  if (!m) {
    return [{
      id: 'rh-unknown', category: 'pregnancy', level: 'info',
      title: `${mother.alias}'s Rh factor is unknown`,
      detail: 'Rh factor matters in pregnancy. A simple blood test will tell you whether it is relevant for you.',
      risk: null, nextSteps: ['Get a blood type & Rh test.'], specialist: 'Primary care'
    }];
  }
  return [];
}

function karyotypeFindings(p) {
  const k = p.report.karyotype;
  const female = p.sex === 'female';
  const base = { id: `karyo-${p.alias}`, category: 'chromosomal', risk: null, specialist: 'Genetic counselor & reproductive endocrinologist' };
  const steps = [
    'Genetic counseling to review the exact rearrangement.',
    'IVF with PGT-SR can select embryos with balanced chromosomes.',
    'In a pregnancy, CVS or amniocentesis can check the baby\'s chromosomes.'
  ];
  if (k === 'rob_21_21') {
    return [{ ...base, level: 'high', title: `Robertsonian translocation 21;21 (${p.alias})`,
      detail: `${p.alias} carries a 21;21 Robertsonian translocation. Nearly every pregnancy using ${p.alias}'s ${female ? 'eggs' : 'sperm'} would either miscarry or have translocation Down syndrome.`,
      nextSteps: ['Genetic counseling before trying to conceive.', 'Donor egg or sperm is usually recommended; discuss all options with a specialist.'] }];
  }
  if (k === 'rob_21') {
    return [{ ...base, level: female ? 'high' : 'moderate', title: `Robertsonian translocation involving chromosome 21 (${p.alias})`,
      detail: `${p.alias} carries a balanced translocation involving chromosome 21. ` +
        (female ? 'When the mother carries it, each pregnancy has about a 10–15% chance of translocation Down syndrome'
          : 'When the father carries it, each pregnancy has about a 1–2% chance of translocation Down syndrome') +
        ', plus a higher chance of miscarriage. This is the one form of Down syndrome that runs in families.',
      nextSteps: steps }];
  }
  if (k === 'balanced') {
    return [{ ...base, level: 'moderate', title: `Balanced chromosome rearrangement (${p.alias})`,
      detail: `${p.alias} carries a balanced translocation or inversion. ${p.alias} is healthy, but pregnancies have a higher chance of miscarriage or of an unbalanced chromosome change.`,
      nextSteps: steps }];
  }
  if (k === 'other') {
    return [{ ...base, level: 'moderate', title: `Chromosomal finding (${p.alias})`,
      detail: `${p.alias}'s karyotype reported a finding that needs specialist review before planning a pregnancy.`,
      nextSteps: ['Genetic counseling to interpret the result.'] }];
  }
  return [];
}

function downSyndromeFinding(mother) {
  if (!Number.isFinite(mother.age)) return [];
  const n = downSyndromeRisk(mother.age);
  return [{
    id: 'ds-age',
    category: 'pregnancy',
    level: mother.age >= 35 ? 'moderate' : 'info',
    title: 'Down syndrome: age-related chance',
    detail: `At ${mother.alias}'s age (${mother.age}), the chance of a baby with Down syndrome is about 1 in ${n.toLocaleString('en-US')} at delivery, and it rises with the mother's age. ` +
      'Most Down syndrome comes from a random extra copy of chromosome 21 when the egg forms. It is not inherited and is not a "mismatch" between partners, ' +
      'so no test before pregnancy can rule it out — but screening during pregnancy finds it reliably.',
    risk: { oneIn: n },
    nextSteps: [
      'Cell-free DNA screening (NIPT) from 10 weeks of pregnancy.',
      'If screening is positive, CVS or amniocentesis gives a definite answer.',
      'The inherited (translocation) form is ruled out by a karyotype — see chromosome results.'
    ],
    specialist: 'Obstetrician / maternal-fetal medicine'
  }];
}

const STI_GUIDE = {
  hiv: { level: 'moderate', text: 'HIV is a manageable condition. With treatment and an undetectable viral load, HIV is not sexually transmitted (Undetectable = Untransmittable).',
    steps: ['Continue treatment and share the latest viral-load result.', 'The HIV-negative partner can take PrEP for extra protection.', 'NYC Health Dept. sexual health clinics offer free PrEP navigation.'] },
  syphilis: { level: 'high', text: 'Syphilis is curable with antibiotics. Avoid sex until treatment is complete and a clinician confirms.',
    steps: ['Treat before intimacy; the partner should be tested and treated too.', 'Retest as advised by the clinician.'] },
  chlamydia: { level: 'high', text: 'Chlamydia is common and curable with antibiotics. Avoid sex for 7 days after treatment.',
    steps: ['Treat before intimacy.', 'Both partners should be treated (New York allows expedited partner therapy).', 'Retest in about 3 months.'] },
  gonorrhea: { level: 'high', text: 'Gonorrhea is curable with an antibiotic injection. Avoid sex for 7 days after treatment.',
    steps: ['Treat before intimacy.', 'The partner should be tested and treated.', 'Retest in about 3 months.'] },
  trich: { level: 'high', text: 'Trichomoniasis is curable with antibiotics.',
    steps: ['Treat before intimacy; the partner should be treated too.', 'Retest in about 3 months.'] },
  hbv: { level: 'moderate', text: 'Hepatitis B can be passed through sex. A safe, effective vaccine protects the partner.',
    steps: ['The partner should check immunity and get vaccinated if needed.', 'Follow-up with a liver specialist; in pregnancy, newborns get a vaccine and immune globulin at birth.'] },
  hcv: { level: 'high', text: 'Hepatitis C is curable in 8–12 weeks with oral medicine. Sexual transmission is uncommon but possible.',
    steps: ['Start treatment — cure rates are over 95%.', 'The partner can be tested.'] },
  hsv2: { level: 'moderate', text: 'Genital herpes is very common and manageable. Daily suppressive medicine and condoms greatly reduce transmission.',
    steps: ['Ask a clinician about suppressive therapy.', 'Avoid sex during outbreaks; use condoms.', 'Tell your OB in pregnancy.'] }
};

function daysBetween(isoDate, today) {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return Infinity;
  return Math.floor((today - d) / 86400000);
}

function stiFindings(p, today, notes) {
  if (!p.shareSti) {
    notes.push(`${p.alias} chose not to share STI results.`);
    return [];
  }
  const out = [];
  const sti = p.report.sti || {};
  const tested = STIS.filter(s => sti[s.id] && sti[s.id] !== 'not_tested');
  for (const s of STIS) {
    if (sti[s.id] === 'positive') {
      const g = STI_GUIDE[s.id];
      out.push({
        id: `sti-${p.alias}-${s.id}`,
        category: 'sexual-health',
        level: g.level,
        title: `${s.name} — ${p.alias}`,
        detail: `${p.alias}'s latest panel was positive for ${s.name}. ${g.text}`,
        risk: null,
        nextSteps: g.steps,
        specialist: 'Sexual health clinic / infectious disease'
      });
    }
  }
  if (!tested.length) {
    out.push({ id: `sti-none-${p.alias}`, category: 'sexual-health', level: 'info',
      title: `No STI results from ${p.alias}`, detail: `${p.alias}'s report has no STI panel.`, risk: null,
      nextSteps: ['NYC Health Dept. sexual health clinics test for free, no insurance needed.'], specialist: 'Sexual health clinic' });
  } else if (daysBetween(p.report.stiTestDate, today) > STI_STALE_DAYS) {
    out.push({ id: `sti-stale-${p.alias}`, category: 'sexual-health', level: 'info',
      title: `${p.alias}'s STI results are over 3 months old`,
      detail: 'Results only cover exposures up to a few weeks before the test. A fresh panel gives you both an up-to-date picture.',
      risk: null, nextSteps: ['Retest — most results are back within a week.'], specialist: 'Sexual health clinic' });
  } else if (tested.length < STIS.length) {
    const missing = STIS.filter(s => !tested.includes(s)).map(s => s.name);
    out.push({ id: `sti-partial-${p.alias}`, category: 'sexual-health', level: 'info',
      title: `${p.alias}'s STI panel is partial`, detail: `Not tested: ${missing.join(', ')}.`, risk: null,
      nextSteps: ['A comprehensive panel covers all eight infections.'], specialist: 'Sexual health clinic' });
  }
  return out;
}

function stiClearFinding(a, b) {
  if (!a.shareSti || !b.shareSti) return [];
  const results = p => Object.values(p.report.sti || {}).filter(v => v !== 'not_tested');
  const ra = results(a), rb = results(b);
  if (!ra.length || !rb.length || [...ra, ...rb].includes('positive')) return [];
  const when = p => (p.report.stiTestDate ? ` (tested ${p.report.stiTestDate})` : '');
  return [{
    id: 'sti-clear',
    category: 'sexual-health',
    level: 'info',
    title: 'STI panels: no infections found',
    detail: `Neither ${a.alias}${when(a)} nor ${b.alias}${when(b)} tested positive for any infection on the panels you shared.`,
    risk: null,
    nextSteps: ['Retest if either of you has a new exposure; results reflect the weeks before each test.'],
    specialist: 'Sexual health clinic'
  }];
}

function donorFindings(p) {
  const out = [];
  const carrier = p.report.carrier || {};
  for (const c of CONDITIONS) {
    if (!POSITIVE.has(carrier[c.id])) continue;
    const xlEgg = c.inheritance === 'XL' && p.sex === 'female';
    out.push({
      id: `donor-${p.alias}-${c.id}`,
      category: 'genetic',
      level: xlEgg ? 'moderate' : 'info',
      title: `${c.name} (${c.gene}) — ${p.alias}`,
      detail: xlEgg
        ? `If ${p.alias}'s eggs are used, sons have a 50% chance of being affected whatever the donor's genes.`
        : `If ${p.alias}'s ${p.sex === 'male' ? 'sperm' : 'eggs'} are used, make sure the donor is screened negative for ${c.gene}.`,
      risk: null,
      nextSteps: ['Ask the sperm/egg bank for the donor\'s carrier-screening results for this gene.'],
      specialist: 'Reproductive endocrinologist'
    });
  }
  return out;
}

function coverage(a, b) {
  let both = 0;
  const gaps = [];
  for (const gene of GENES) {
    const conds = CONDITIONS.filter(c => c.gene === gene);
    const t = r => conds.some(c => r.carrier?.[c.id] && r.carrier[c.id] !== 'not_tested');
    if (t(a.report) && t(b.report)) both++;
    else gaps.push(gene);
  }
  return { bothScreened: both, total: GENES.length, gaps };
}

const HEADLINES = {
  incomplete: ['Waiting for both reports', 'Each partner needs a report on file before we can compare.'],
  clear: ['No shared risks found', 'Nothing in your two reports points to a shared genetic risk or a sexual-health concern.'],
  review: ['A few things worth discussing', 'Nothing urgent, but there are gaps or routine items to sort out together.'],
  counsel: ['Talk to a specialist together', 'We found something that deserves a conversation with a genetic counselor or clinician. It doesn\'t mean you can\'t have a healthy family.']
};

function analyzeCouple({ a, b, today = new Date() }) {
  const notes = [];
  if (!a.report || !b.report) {
    const [headline, summary] = HEADLINES.incomplete;
    return { verdict: 'incomplete', headline, summary, biological: false, findings: [], coverage: null, notes };
  }

  const sexes = [a.sex, b.sex];
  const biological = sexes.includes('female') && sexes.includes('male');
  let findings = [];

  if (biological) {
    const mother = a.sex === 'female' ? a : b;
    const father = mother === a ? b : a;
    findings.push(...arFindings(a, b));
    findings.push(...xlFindings(mother, father));
    findings.push(...rhFindings(mother, father));
    findings.push(...downSyndromeFinding(mother));
  } else {
    notes.push('Combined-offspring genetics apply when one partner provides the egg and the other the sperm. ' +
      'For your couple, each partner\'s results matter when choosing a donor, so we list them individually.');
    findings.push(...donorFindings(a), ...donorFindings(b));
  }
  findings.push(...karyotypeFindings(a), ...karyotypeFindings(b));
  findings.push(...stiFindings(a, today, notes), ...stiFindings(b, today, notes));
  findings.push(...stiClearFinding(a, b));

  findings = findings
    .map((f, i) => ({ ...f, _i: i }))
    .sort((x, y) => LEVEL_ORDER[x.level] - LEVEL_ORDER[y.level] || x._i - y._i)
    .map(({ _i, ...f }) => f);

  const verdict = findings.some(f => f.level === 'high') ? 'counsel'
    : findings.some(f => f.level === 'moderate') ? 'review' : 'clear';
  const [headline, summary] = HEADLINES[verdict];
  return { verdict, headline, summary, biological, findings, coverage: coverage(a, b), notes };
}

module.exports = { analyzeCouple, downSyndromeRisk, HEADLINES };
