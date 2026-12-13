import type { Centre } from './types.ts';

type PortalCentre = Pick<Centre, 'operator' | 'address'>;
type InquiryCentre = Pick<Centre, 'name' | 'operator' | 'address'>;

const BRITISH_COUNCIL_RESULTS = 'https://ieltsregistration.britishcouncil.org/ttp';
const IDP_RESULTS = 'https://account.ielts.idp.com/';
const IDP_INDIA_RESULTS = 'https://www.ieltsidpindia.com/access/candidatelogin';
const IELTS_USA_RESULTS = 'https://ieltsregistration.registration-ieltsusa.org/ttp';
const IDP_CHINA_RESULTS = 'https://sign.idpielts.cn/personal-test';
const BRITISH_COUNCIL_CHINA_RESULTS = 'https://ielts.neea.cn/login';
export const BRITISH_COUNCIL_CHINA_MINI_PROGRAM_QR =
  '/assets/bc-ielts-china-mini-program.png';
export const BRITISH_COUNCIL_CHINA_OSR_GUIDE =
  'https://www.chinaielts.org/book-ielts/one-skill-retake';
const BRITISH_COUNCIL_RAW_SCORE_FORM = 'https://forms.office.com/r/qj0ECRwGuD';
const IDP_SCORE_BREAKDOWN_FORM = 'https://ielts.idp.com/results/scorebreakdownrequest';

/**
 * Mainland British Council candidates use the official WeChat mini-program
 * for their test record, results and One Skill Retake. NEEA remains available
 * as a browser-based result-service fallback.
 */
export function usesBritishCouncilChinaMiniProgram(centre: PortalCentre): boolean {
  return (
    centre.operator === 'British Council' && centre.address.country?.toUpperCase() === 'CN'
  );
}

/**
 * Candidate results portals vary by operator and, for the IDP India candidate
 * system (India and Bhutan) and both operators in China, by test country.
 */
export function resultPortalUrl(centre: PortalCentre): string | null {
  const country = centre.address.country?.toUpperCase();

  if (centre.operator === 'IELTS USA') return IELTS_USA_RESULTS;
  if (centre.operator === 'British Council') {
    return country === 'CN' ? BRITISH_COUNCIL_CHINA_RESULTS : BRITISH_COUNCIL_RESULTS;
  }
  if (centre.operator === 'IDP') {
    if (country === 'CN') return IDP_CHINA_RESULTS;
    if (country === 'IN' || country === 'BT') return IDP_INDIA_RESULTS;
    return IDP_RESULTS;
  }
  return null;
}

/** A result may remain OSR-eligible at another centre operated by the same provider. */
export function resultsActionLabel(): string {
  return 'Results & One Skill Retake';
}

/**
 * British Council and IELTS USA share one raw-score request form. IDP now
 * takes score breakdown requests through its own online form (this replaced
 * emailing its privacy office).
 */
export function rawScoreInquiryUrl(centre: InquiryCentre): string | null {
  if (centre.operator === 'British Council' || centre.operator === 'IELTS USA') {
    return BRITISH_COUNCIL_RAW_SCORE_FORM;
  }
  if (centre.operator === 'IDP') return IDP_SCORE_BREAKDOWN_FORM;
  return null;
}
