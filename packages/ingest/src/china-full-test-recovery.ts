import { offeringCategory, offeringModule, type Centre } from '@ielts-map/core';
import { applyChinaFullTestRecovery } from '@ielts-map/core/china-osr';
import type { HistoricalCentre } from './centre-history.ts';
import { stripTags } from './html.ts';

export const NEEA_ADMISSION_REGISTER = 'https://news.neea.cn/IELTS/zh_CN/AE501EE2572D07FBE0530746C80AB527.html';
export const BC_CHINA_FEES = 'https://www.chinaielts.org/about-ielts/ielts';
const REMOVAL_SNAPSHOT = '2026-11-08T02:11:48.521Z';

// Only computer-test rows with a reviewed institution or campus identity.
// NEEA's labels are evidence; the archived IELTS.org record supplies the name.
const computerVenues = {
  'British Council 北京雅思机考考点': 'british-council-beijing',
  'BritishCouncil北京机考中心国贸商圈考场': 'british-council-beijing-cbd-venue',
  'British Council 北京雅思机考考点嘉华世达（崇文门）': 'british-council-beijing-chivast-education-international-chongwenmen',
  'British Council上海雅思机考考点': 'british-council-shanghai',
  'British Council 广州雅思机考考点': 'british-council-guangzhou',
  'British Council重庆雅思机考考点': 'british-council-chongqing',
  '北京王府学校雅思机考考点': 'beijing-royal-school',
  '北京理工大学雅思机考考点': 'beijing-institute-of-technology',
  '哈尔滨工程大学雅思机考考点松北分考场': 'harbin-engineering-university-ielts-on-computer-test-centre-songbei',
  '安徽开放大学雅思机考考点': 'anhui-open-university',
  '福建省教育国际交流协会雅思机考考点': 'fujian-provincial-education-association-for-international-exchange',
  '宁波华茂外国语学校雅思机考考点': 'ningbo-huamao-foreign-language-school',
  '河南大学雅思机考考点': 'henan-university',
  '东莞文盛外籍人员子女学校雅思机考考点': 'international-school-of-dongguan',
  '江苏传媒学校（江苏广电鼓楼荔枝广场）雅思机考考点': 'jiangsu-communication-and-media-school-jsbc-gulou-litchi-plaza',
  '江西财经大学雅思机考考点': 'jiangxi-university-of-finance-and-economics',
  '南京林业大学雅思机考考点': 'nanjing-forestry-university',
  '南京航空航天大学雅思机考考点': 'nanjing-university-of-aeronautics-and-astronautics',
  '南京信息工程大学雅思机考考点': 'nanjing-university-of-information-science-and-technology',
  '南京理工大学紫金学院雅思机考考点': 'nanjing-university-of-science-and-technology-zijin-college',
  '东北财经大学雅思机考考点': 'dongbei-university-of-finance-and-economics',
  '长春工业大学雅思机考考点': 'changchun-university-of-technology',
  '内蒙古师范大学雅思机考考点': 'inner-mongolia-normal-university',
  '西北师范大学雅思机考考点': 'northwest-normal-university',
  '齐鲁工业大学雅思机考考试中心': 'qilu-university-of-technology',
  '山东财经大学雅思机考考点': 'shandong-university-of-finance-and-economics',
  '上海师范大学雅思机考考点': 'shanghai-normal-university-ioc',
  '广东轻工职业技术大学雅思机考考点': 'guangdong-industry-polytechnic-university',
  '华南理工大学雅思机考考点': 'south-china-university-of-technology',
  '西南财经大学雅思机考考点': 'southwestern-university-of-finance-and-economics',
  '浙江大学雅思机考考点': 'zhejiang-university',
  '浙江科技大学雅思机考考点': 'zhejiang-university-of-science-and-technology',
  '(长沙)保险职业学院雅思机考考点': 'changsha-insurance-professional-college',
} as const;

export function preRemovalChinaCentres(history: readonly HistoricalCentre[]): Centre[] {
  return history.filter(({ archivedAt, centre }) => archivedAt === REMOVAL_SNAPSHOT &&
    centre.operator === 'British Council' && centre.address.country === 'CN').map(({ centre }) => centre);
}

function rows(html: string): string[][] {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => stripTags(cell[1]!)),
  );
}

function label(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, '');
}

export function recoverChinaFullTestCentres(
  index: string,
  fees: string,
  active: readonly Centre[],
  historical: readonly Centre[],
  observedAt: string,
): Centre[] {
  const content = index.match(/<div\s+class="content"[^>]*>\s*(<table\b[\s\S]*?<\/table>)/i)?.[1];
  const register = content ? rows(content) : [];
  if (!register[0]?.includes('考点名称')) throw new Error('NEEA admission register table is missing.');
  const registered = new Set(register.slice(1).flatMap((row) => row.at(-2) ? [label(row.at(-2)!)] : []));
  const approved = new Set(Object.entries(computerVenues).filter(([name]) => registered.has(label(name))).map(([, slug]) => slug as string));
  if (!approved.size) throw new Error('NEEA admission register has no recognized computer-test venues.');

  const prices = rows(fees).filter(([name]) => name && /^雅思考试\(IELTS\)-学术类\/培训类$/u.test(label(name)));
  const priceText = prices[0]?.[1];
  const price = priceText && label(priceText).match(/^([1-9]\d*)元$/u);
  if (prices.length !== 1 || !priceText || !price) throw new Error('British Council standard IELTS fee is missing.');
  const parsedPrice = Number(price[1]);
  const recovered = historical.flatMap((centre): Centre[] => {
    if (!approved.has(centre.ieltsOrgSlug)) return [];
    const offerings = centre.offerings.filter((offering) => {
      const module = offeringModule(offering);
      return offering.format === 'computer_delivered' && offeringCategory(offering) === 'standard' &&
        (module === 'academic' || module === 'general_training');
    }).map((offering) => ({
      ...offering, priceText, parsedPrice, parsedCurrency: 'CNY', priceParseStatus: 'verified' as const,
    }));
    if (!offerings.length) return [];
    return [{
      ...centre,
      formats: ['computer_delivered'], offerings, priceFromText: priceText, parsedPriceFrom: parsedPrice, parsedCurrency: 'CNY',
      bookingUrl: 'https://ielts.neea.cn/',
      offersOneSkillRetake: false, oneSkillRetakeOnly: false, isPublishable: true,
      sources: [{
        source: 'NEEA admission register', url: NEEA_ADMISSION_REGISTER, externalSlug: centre.ieltsOrgSlug,
        stillPresent: true, seenAt: observedAt,
      }, ...centre.sources.map((source) => ({ ...source, stillPresent: false }))],
      lastSeenAt: observedAt,
    }];
  });
  return applyChinaFullTestRecovery(active, { generatedAt: observedAt, centres: recovered }).slice(active.length)
    .sort((a, b) => a.id.localeCompare(b.id));
}
