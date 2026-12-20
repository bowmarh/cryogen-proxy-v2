'use strict';
// ZRL division limits: a rider over the zFTP or zMAP ceiling for their team's division cannot enter that race
// (WTRL Rules & Scoring, 2026/27 season, checked 20 Dec 2026: https://www.wtrl.racing/zrl/resources/).
// Standard ceilings are the next pace group's thresholds; Development divisions have stricter ceilings and no
// category upgrades. Open divisions also carry a minimum zFTP wattage floor for the category above, so a light
// rider over a w/kg ceiling but under that floor is not flagged (Zwift category enforcement works the same way).
// This only flags riders for staff/captains: nobody is moved automatically. Update LIMITS when WTRL republishes.

const LIMITS = {
  source: 'WTRL Rules & Scoring 2026/27 (checked 20 Dec 2026)',
  standard: {
    open:   { A: null, B: { zftp: 4.2, zmap: 5.1, floorW: 250 }, C: { zftp: 3.36, zmap: 4.1, floorW: 200 }, D: { zftp: 2.63, zmap: 3.2, floorW: 150 } },
    women:  { A: null, B: { zftp: 3.88, zmap: 4.8 }, C: { zftp: 3.36, zmap: 4.1 }, D: { zftp: 2.63, zmap: 3.2 } },
  },
  development: {
    open:   { A: { zftp: 4.37, zmap: 5.33 }, B: { zftp: 3.74, zmap: 4.53 }, C: { zftp: 3.08, zmap: 3.68 }, D: { zftp: 2.40, zmap: 2.83 } },
    women:  { A: { zftp: 4.36, zmap: 5.29 }, B: { zftp: 3.74, zmap: 4.53 }, C: { zftp: 3.08, zmap: 3.68 }, D: { zftp: 2.40, zmap: 2.83 } },
  },
};

const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const r2 = n => Math.round(n * 100) / 100;

// check({ cat, dev, women, zftp, zmap, zftpW }) — zftp/zmap in w/kg, zftpW absolute watts (0/omitted = unknown).
// Returns { status: 'ok'|'over'|'unknown', reasons: [...], limit } — unknown when a figure needed for the
// ceiling is missing, so staff see "cannot check" rather than a false pass.
function check(input = {}) {
  const cat = String(input.cat || '').toUpperCase();
  const table = LIMITS[input.dev ? 'development' : 'standard'][input.women ? 'women' : 'open'];
  if (!table || !(cat in table)) return { status: 'unknown', reasons: [`no WTRL limit known for category ${cat || '?'}`], limit: null };
  const limit = table[cat];
  const zftp = num(input.zftp), zmap = num(input.zmap), zftpW = num(input.zftpW);
  if (!limit) return { status: (zftp || zmap) ? 'ok' : 'unknown', reasons: (zftp || zmap) ? [] : ['no zFTP/zMAP figure yet'], limit: null };
  const reasons = [], missing = [];
  const over = (label, value, ceiling) => {
    if (!value) { missing.push(label); return; }
    if (value < ceiling - 1e-9) return;
    // Open standard divisions: the wattage floor of the category above gates the w/kg ceiling.
    if (limit.floorW && zftpW && zftpW < limit.floorW) return;
    reasons.push(`${label} ${r2(value)} w/kg is at/over the ${input.dev ? 'Development ' : ''}${cat} limit of ${ceiling} w/kg`);
  };
  over('zFTP', zftp, limit.zftp);
  over('zMAP', zmap, limit.zmap);
  if (reasons.length) return { status: 'over', reasons, limit };
  if (missing.length) return { status: 'unknown', reasons: [`no ${missing.join(' or ')} figure yet, so the ${cat} limit cannot be checked`], limit };
  return { status: 'ok', reasons: [], limit };
}

const isWomens = team => /\b(women|woman|ladies|female)\b/i.test(`${(team && team.league) || ''} ${(team && team.name) || ''} ${(team && team.division) || ''}`);

module.exports = { LIMITS, check, isWomens };
