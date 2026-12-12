import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { useEffect, useState } from 'react';
import { checkSubscriptionAccess } from '../../services/subscriptionService';
import PageLoader from './PageLoader';
import { writeHeldFirstEntry } from '../../services/onboardingWriteBack';
import { isFreePlanMember } from '../../lib/freePlan';
import { ProLockProvider } from './ProVeil';

export type ProFeature = 'analytics' | 'calendar' | 'nova';

/*
  requirePaid names the Pro screen this route is. A free plan member (joined
  before FREE_PLAN_CLOSED_AT, no subscription) sees that screen with every section veiled (see ProVeil) instead of
  the paywall; every other route lets them in. Anyone else without access gets the paywall.
*/
export default function PrivateRoute({ children, requirePaid }: { children: React.ReactNode; requirePaid?: ProFeature }) {
  const { user, loading: authLoading } = useAuth();
  const [subscriptionChecking, setSubscriptionChecking] = useState(true);
  const [hasAccess, setHasAccess] = useState(false);
  const location = useLocation();

  useEffect(() => {
    async function checkAccess() {
      if (user && !authLoading) {
        if (location.pathname === '/payment') {
          setHasAccess(true);
          setSubscriptionChecking(false);
          return;
        }

        const access = await checkSubscriptionAccess();
        setHasAccess(access.hasAccess);
        /*
          The first point at which the entry from onboarding can be saved -
          see onboardingWriteBack. Not awaited: the page should not wait on it,
          and the journal picks the row up through realtime when it lands.
          Free plan members can save it without a subscription.
        */
        if (access.hasAccess || isFreePlanMember(user)) void writeHeldFirstEntry();
        setSubscriptionChecking(false);
      } else if (!authLoading) {
        setSubscriptionChecking(false);
      }
    }

    checkAccess();
  }, [user, authLoading, location.pathname]);

  if (authLoading || subscriptionChecking) {
    return <PageLoader className="min-h-[calc(100vh-4rem)]" />;
  }

  if (!user) {
    return <Navigate to="/auth" />;
  }

  if (!hasAccess && location.pathname !== '/payment') {
    if (!isFreePlanMember(user)) return <Navigate to="/payment" />;
    if (requirePaid) return <ProLockProvider locked>{children}</ProLockProvider>;
  }

  return <>{children}</>;
}
