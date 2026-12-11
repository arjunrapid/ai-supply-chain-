'use strict';

/**
 * Medical reference data used by the compatibility engine and the report forms.
 *
 * Inheritance:
 *   AR = autosomal recessive  -> a child is affected only if BOTH parents pass on a variant
 *        in the same gene (25% per pregnancy when both are carriers).
 *   XL = X-linked             -> a carrier mother passes the variant to 50% of children;
 *        sons who inherit it are typically affected.
 *
 * Conditions that share a gene (e.g. sickle cell + beta-thalassemia, both HBB) are matched
 * by gene, because one parent with each can have a child with a combined condition.
 */
const CONDITIONS = [
  // ---- Autosomal recessive ----
  { id: 'cf', name: 'Cystic fibrosis', gene: 'CFTR', inheritance: 'AR',
    summary: 'Thick mucus damages the lungs and digestive system. Treatments have improved a lot, but it is lifelong.',
    population: 'About 1 in 25 people of Northern European ancestry are carriers; common in all groups.' },
  { id: 'sma', name: 'Spinal muscular atrophy', gene: 'SMN1', inheritance: 'AR',
    summary: 'Loss of motor neurons causing muscle weakness. Newer gene therapies exist, especially when treated early.',
    population: 'About 1 in 40–60 people of all ancestries are carriers.' },
  { id: 'scd', name: 'Sickle cell disease', gene: 'HBB', inheritance: 'AR',
    summary: 'Red blood cells become rigid and sickle-shaped, causing pain crises, anemia and organ damage.',
    population: 'About 1 in 13 Black Americans carry sickle cell trait; also common in Hispanic, Middle Eastern, South Asian and Mediterranean ancestry.' },
  { id: 'bthal', name: 'Beta-thalassemia', gene: 'HBB', inheritance: 'AR',
    summary: 'Reduced hemoglobin production causing anemia, from mild to transfusion-dependent.',
    population: 'Common in Mediterranean, Middle Eastern, South Asian, Southeast Asian and African ancestry.' },
  { id: 'athal', name: 'Alpha-thalassemia', gene: 'HBA1/HBA2', inheritance: 'AR',
    summary: 'Reduced alpha-globin. Severity depends on how many of four gene copies are missing; the most severe form is fatal before birth.',
    population: 'Common in Southeast Asian, Chinese, Filipino, African and Mediterranean ancestry.' },
  { id: 'tay', name: 'Tay-Sachs disease', gene: 'HEXA', inheritance: 'AR',
    summary: 'Progressive destruction of nerve cells; the infantile form is fatal in early childhood.',
    population: 'About 1 in 30 Ashkenazi Jewish, French-Canadian and Cajun individuals are carriers.' },
  { id: 'gaucher', name: 'Gaucher disease (type 1)', gene: 'GBA1', inheritance: 'AR',
    summary: 'Fatty substances build up in organs and bones. Type 1 is treatable with enzyme therapy.',
    population: 'About 1 in 15 Ashkenazi Jewish individuals are carriers.' },
  { id: 'canavan', name: 'Canavan disease', gene: 'ASPA', inheritance: 'AR',
    summary: 'Progressive brain disorder beginning in infancy.',
    population: 'About 1 in 40 Ashkenazi Jewish individuals are carriers.' },
  { id: 'fd', name: 'Familial dysautonomia', gene: 'ELP1', inheritance: 'AR',
    summary: 'Affects the nerves that control involuntary functions such as breathing and blood pressure.',
    population: 'About 1 in 30 Ashkenazi Jewish individuals are carriers.' },
  { id: 'pku', name: 'Phenylketonuria (PKU)', gene: 'PAH', inheritance: 'AR',
    summary: 'The body cannot break down phenylalanine. Managed with a lifelong special diet from birth.',
    population: 'About 1 in 50 people of European ancestry are carriers.' },
  { id: 'gjb2', name: 'Hereditary hearing loss (GJB2)', gene: 'GJB2', inheritance: 'AR',
    summary: 'The most common genetic cause of hearing loss present at birth.',
    population: 'About 1 in 30 people in many populations are carriers.' },
  { id: 'smpd1', name: 'Niemann-Pick disease (types A/B)', gene: 'SMPD1', inheritance: 'AR',
    summary: 'Fatty material builds up in the spleen, liver, lungs and (in type A) brain.',
    population: 'About 1 in 90 Ashkenazi Jewish individuals are carriers.' },
  { id: 'bloom', name: 'Bloom syndrome', gene: 'BLM', inheritance: 'AR',
    summary: 'Short stature, sun sensitivity and a high risk of cancer.',
    population: 'About 1 in 100 Ashkenazi Jewish individuals are carriers.' },
  { id: 'wilson', name: 'Wilson disease', gene: 'ATP7B', inheritance: 'AR',
    summary: 'Copper builds up in the liver and brain; treatable when found early.',
    population: 'About 1 in 90 people are carriers.' },
  // ---- X-linked ----
  { id: 'fragx', name: 'Fragile X syndrome', gene: 'FMR1', inheritance: 'XL',
    summary: 'The most common inherited cause of intellectual disability. Risk depends on the size of the FMR1 repeat in the mother.',
    population: 'About 1 in 150–250 women carry a premutation.' },
  { id: 'dmd', name: 'Duchenne / Becker muscular dystrophy', gene: 'DMD', inheritance: 'XL',
    summary: 'Progressive muscle weakness, mainly affecting boys.',
    population: 'About 1 in 3,500–5,000 boys are affected; a third of cases are new mutations.' },
  { id: 'hemA', name: 'Hemophilia A', gene: 'F8', inheritance: 'XL',
    summary: 'Blood does not clot normally; treatable with clotting-factor therapy.',
    population: 'About 1 in 5,000 boys are born with it.' },
  { id: 'g6pd', name: 'G6PD deficiency', gene: 'G6PD', inheritance: 'XL',
    summary: 'Red blood cells break down after certain foods, infections or medicines. Usually mild and managed by avoiding triggers.',
    population: 'Common in African, Mediterranean, Middle Eastern and Asian ancestry.' }
];

const CARRIER_STATUSES = [
  { id: 'not_tested', label: 'Not tested' },
  { id: 'negative', label: 'Negative (not a carrier)' },
  { id: 'carrier', label: 'Carrier' },
  { id: 'affected', label: 'Affected (has the condition)' }
];

const STIS = [
  { id: 'hiv', name: 'HIV', curable: false },
  { id: 'syphilis', name: 'Syphilis', curable: true },
  { id: 'chlamydia', name: 'Chlamydia', curable: true },
  { id: 'gonorrhea', name: 'Gonorrhea', curable: true },
  { id: 'trich', name: 'Trichomoniasis', curable: true },
  { id: 'hbv', name: 'Hepatitis B', curable: false },
  { id: 'hcv', name: 'Hepatitis C', curable: true },
  { id: 'hsv2', name: 'Herpes (HSV-2)', curable: false }
];

const STI_STATUSES = [
  { id: 'not_tested', label: 'Not tested' },
  { id: 'negative', label: 'Negative' },
  { id: 'positive', label: 'Positive' }
];

const KARYOTYPES = [
  { id: 'not_tested', label: 'Not tested' },
  { id: 'normal', label: 'Normal (46,XX or 46,XY)' },
  { id: 'rob_21', label: 'Robertsonian translocation involving chromosome 21 (e.g. 14;21)' },
  { id: 'rob_21_21', label: 'Robertsonian translocation 21;21' },
  { id: 'balanced', label: 'Other balanced translocation or inversion' },
  { id: 'other', label: 'Other chromosomal finding' }
];

const BLOOD_TYPES = ['', 'A', 'B', 'AB', 'O'];
const RH = ['', 'positive', 'negative'];

/**
 * Down syndrome (trisomy 21) risk at delivery by maternal age.
 * Commonly cited figures (Hook 1983, used in ACOG patient materials).
 */
const DOWN_SYNDROME_BY_AGE = [
  [20, 1667], [25, 1250], [30, 952], [31, 909], [32, 769], [33, 625], [34, 500],
  [35, 385], [36, 294], [37, 227], [38, 175], [39, 137], [40, 106], [41, 82],
  [42, 64], [43, 50], [44, 38], [45, 30], [46, 23], [47, 18], [48, 14], [49, 11]
];

/**
 * New York City testing locations. These are real institutions known to offer the listed
 * kinds of services. Entwine has NO affiliation with them yet: this is a pilot directory of
 * prospective partners, and every price is an estimated self-pay range to confirm with the
 * provider (insurance often covers physician-ordered carrier screening).
 */
const PACKAGES = [
  { id: 'carrier', name: 'Expanded carrier screening', desc: 'Blood or saliva test for carrier status in hundreds of recessive and X-linked genes.', turnaround: '2–3 weeks' },
  { id: 'sti', name: 'Comprehensive STI panel', desc: 'HIV, syphilis, chlamydia, gonorrhea, trichomoniasis, hepatitis B & C, HSV-2.', turnaround: '2–5 days' },
  { id: 'karyotype', name: 'Chromosome analysis (karyotype)', desc: 'Looks for balanced translocations that raise miscarriage and chromosomal risk.', turnaround: '2–3 weeks' },
  { id: 'bloodtype', name: 'Blood type & Rh factor', desc: 'ABO blood group and Rh(D) status.', turnaround: '1–2 days' },
  { id: 'hgb', name: 'Hemoglobin screen', desc: 'CBC + hemoglobin electrophoresis for sickle cell and thalassemia traits.', turnaround: '2–5 days' },
  { id: 'counsel', name: 'Genetic counseling (couple, 60 min)', desc: 'Licensed genetic counselor reviews both reports and options with you.', turnaround: 'Appointment' },
  { id: 'bundle', name: 'Entwine Couple Essentials', desc: 'Carrier screening + STI panel + blood type/Rh for one person, with results sent to Entwine.', turnaround: '2–3 weeks' }
];

const HOSPITALS = [
  { id: 'nyu', name: 'NYU Langone Health (Tisch Hospital)', borough: 'Manhattan',
    address: '550 First Avenue, New York, NY 10016',
    dept: 'Genetic counseling & reproductive genetics',
    prices: { carrier: [300, 700], sti: [200, 450], karyotype: [400, 900], bloodtype: [30, 80], hgb: [60, 150], counsel: [250, 450], bundle: [550, 950] } },
  { id: 'sinai', name: 'Mount Sinai Hospital', borough: 'Manhattan',
    address: '1 Gustave L. Levy Place, New York, NY 10029',
    dept: 'Genetics & genomic sciences; Jewish genetic health screening',
    prices: { carrier: [250, 650], sti: [200, 450], karyotype: [400, 900], bloodtype: [30, 80], hgb: [60, 150], counsel: [250, 450], bundle: [500, 900] } },
  { id: 'nyp-cumc', name: 'NewYork-Presbyterian / Columbia', borough: 'Manhattan',
    address: '622 West 168th Street, New York, NY 10032',
    dept: 'Prenatal & reproductive genetics',
    prices: { carrier: [300, 700], sti: [180, 420], karyotype: [400, 900], bloodtype: [30, 80], hgb: [60, 150], counsel: [250, 450], bundle: [550, 950] } },
  { id: 'nyp-wcm', name: 'NewYork-Presbyterian / Weill Cornell', borough: 'Manhattan',
    address: '525 East 68th Street, New York, NY 10065',
    dept: 'Reproductive medicine & genetic counseling',
    prices: { carrier: [300, 750], sti: [200, 450], karyotype: [450, 950], bloodtype: [30, 80], hgb: [60, 150], counsel: [275, 475], bundle: [575, 975] } },
  { id: 'lenox', name: 'Lenox Hill Hospital (Northwell)', borough: 'Manhattan',
    address: '100 East 77th Street, New York, NY 10075',
    dept: 'Maternal-fetal medicine & genetics',
    prices: { carrier: [300, 700], sti: [180, 420], karyotype: [400, 900], bloodtype: [30, 80], hgb: [60, 150], counsel: [250, 450], bundle: [550, 950] } },
  { id: 'bellevue', name: 'NYC Health + Hospitals / Bellevue', borough: 'Manhattan',
    address: '462 First Avenue, New York, NY 10016',
    dept: 'Public hospital — sliding-scale fees by income (NYC Care)',
    prices: { carrier: [150, 450], sti: [0, 150], karyotype: [250, 600], bloodtype: [15, 50], hgb: [30, 90], counsel: [0, 250], bundle: [200, 600] } },
  { id: 'monte', name: 'Montefiore Medical Center (Moses)', borough: 'Bronx',
    address: '111 East 210th Street, Bronx, NY 10467',
    dept: 'Reproductive genetics',
    prices: { carrier: [250, 650], sti: [180, 400], karyotype: [400, 850], bloodtype: [30, 75], hgb: [50, 140], counsel: [225, 425], bundle: [500, 900] } },
  { id: 'maimo', name: 'Maimonides Medical Center', borough: 'Brooklyn',
    address: '4802 Tenth Avenue, Brooklyn, NY 11219',
    dept: 'Genetics & maternal-fetal medicine',
    prices: { carrier: [250, 650], sti: [180, 400], karyotype: [400, 850], bloodtype: [30, 75], hgb: [50, 140], counsel: [225, 425], bundle: [500, 900] } },
  { id: 'nyp-queens', name: 'NewYork-Presbyterian Queens', borough: 'Queens',
    address: '56-45 Main Street, Flushing, NY 11355',
    dept: 'Women\'s health & genetics',
    prices: { carrier: [250, 650], sti: [180, 400], karyotype: [400, 850], bloodtype: [30, 75], hgb: [50, 140], counsel: [225, 425], bundle: [500, 900] } },
  { id: 'siuh', name: 'Staten Island University Hospital (Northwell)', borough: 'Staten Island',
    address: '475 Seaview Avenue, Staten Island, NY 10305',
    dept: 'Maternal-fetal medicine & genetics',
    prices: { carrier: [250, 650], sti: [180, 400], karyotype: [400, 850], bloodtype: [30, 75], hgb: [50, 140], counsel: [225, 425], bundle: [500, 900] } },
  { id: 'doh-chelsea', name: 'NYC Health Dept. Chelsea Sexual Health Clinic', borough: 'Manhattan',
    address: '303 Ninth Avenue, New York, NY 10001',
    dept: 'Free, confidential STI & HIV testing — no insurance or ID required',
    prices: { sti: [0, 0], bloodtype: null } },
  { id: 'pp-manhattan', name: 'Planned Parenthood — Manhattan Health Center', borough: 'Manhattan',
    address: '26 Bleecker Street, New York, NY 10012',
    dept: 'Sexual health — sliding-scale fees',
    prices: { sti: [0, 250] } }
];

/** Entwine's own (proposed) plans. */
const PLANS = [
  { id: 'free', name: 'Free', price: '$0', per: 'forever',
    features: ['Anonymous account & alias', 'Upload your own reports', 'Partner linking with double consent', 'Compatibility analysis on self-reported results'] },
  { id: 'verified', name: 'Verified', price: '$29', per: 'per person',
    features: ['Everything in Free', 'Results sent directly from a NYC partner lab', '“Lab-verified” badge your partner can trust', 'Booking & reminders at partner hospitals'], featured: true },
  { id: 'couple', name: 'Couple Concierge', price: '$149', per: 'per couple',
    features: ['Everything in Verified, for two', 'Coordinated same-day testing', '60-min genetic counselor session (insurance billed where possible)', 'Priority referrals to reproductive specialists'] }
];

function conditionById(id) { return CONDITIONS.find(c => c.id === id); }
function hospitalById(id) { return HOSPITALS.find(h => h.id === id); }
function packageById(id) { return PACKAGES.find(p => p.id === id); }

module.exports = {
  CONDITIONS, CARRIER_STATUSES, STIS, STI_STATUSES, KARYOTYPES, BLOOD_TYPES, RH,
  DOWN_SYNDROME_BY_AGE, PACKAGES, HOSPITALS, PLANS,
  conditionById, hospitalById, packageById
};
