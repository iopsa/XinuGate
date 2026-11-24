/**
 *  URL
 * /
 * 
 */
import bestproxyLogo from '@/assets/icons/bestproxy.png';

export type Sponsor = {
  /**  */
  name: string;
  /**  */
  url: string;
  /**  */
  logo?: string;
};

export const SPONSORS: readonly Sponsor[] = [
  {
    name: 'BestProxy.com',
    url: 'https://bestproxy.com/?keyword=ayh7otlb',
    logo: bestproxyLogo,
  },
];
