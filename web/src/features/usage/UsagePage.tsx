/**
 * /#/usage entry point. The page is a 1:1 port of xroute's Usage & Analytics
 * screen; see ./xroute/ for the implementation.
 */
import { AnalyticsView } from './xroute/AnalyticsView';

export function UsagePage() {
  return <AnalyticsView />;
}

export default UsagePage;
