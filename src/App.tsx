import { Suspense, useState, useEffect } from 'react';
import { lazyWithReload } from './lib/lazyWithReload';
import { Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { AccountProvider } from './lib/accountContext';
import { DateRangeProvider } from './lib/dateRangeContext';
import { ToastProvider, useToast } from './lib/toastContext';
import { NovaProvider } from './lib/novaContext';
import { TourProvider, TourNavigationSetter } from './lib/tourContext';
import { DataSyncProvider } from './lib/dataSync';
import { PreferencesProvider } from './lib/preferencesContext';
import { verifyTrialCard } from './services/trialCard';
import Header from './components/layout/Header';
import Sidebar from './components/layout/Sidebar';
import PrivateRoute from './components/shared/PrivateRoute';
import { hasContinuedFree, isFreePlanMember, markContinuedFree } from './lib/freePlan';
import WelcomeAnimation from './components/shared/WelcomeAnimation';
import ProfileSetup from './components/auth/ProfileSetup';
import TourOverlay from './components/tour/TourOverlay';
import PageLoader from './components/shared/PageLoader';
import CookieConsent from './components/shared/CookieConsent';
import ScrollToTop from './components/layout/ScrollToTop';
import { trackPageView, setAuthState } from './lib/analytics';
import { captureAppPageView, identifyUser, resetUser } from './lib/productAnalytics';

// lazyWithReload, not React's bare lazy: a deploy renames every hashed chunk
// and deletes the old ones, so anyone with the page already open asks for a
// file that no longer exists and hits "Failed to fetch dynamically imported
// module". Seen for real in production from an Instagram in-app browser.
const Sales = lazyWithReload('Sales', () => import('./pages/Sales'));
const Auth = lazyWithReload('Auth', () => import('./pages/Auth'));
const Onboarding = lazyWithReload('Onboarding', () => import('./pages/Onboarding'));
const Audit = lazyWithReload('Audit', () => import('./pages/Audit'));
const Payment = lazyWithReload('Payment', () => import('./pages/Payment'));
const Affiliates = lazyWithReload('Affiliates', () => import('./pages/Affiliates'));
const Dashboard = lazyWithReload('Dashboard', () => import('./pages/Dashboard'));
const Journal = lazyWithReload('Journal', () => import('./pages/Journal'));
const Analytics = lazyWithReload('Analytics', () => import('./pages/Analytics'));
const Calendar = lazyWithReload('Calendar', () => import('./pages/Calendar'));
const Settings = lazyWithReload('Settings', () => import('./pages/Settings'));
const Profile = lazyWithReload('Profile', () => import('./pages/Profile'));
const NovaAssistant = lazyWithReload('NovaAssistant', () => import('./pages/NovaAssistant'));
const TradeLogs = lazyWithReload('TradeLogs', () => import('./pages/TradeLogs'));
const Checklists = lazyWithReload('Checklists', () => import('./pages/Checklists'));
const TermsOfService = lazyWithReload('TermsOfService', () => import('./pages/TermsOfService'));
const PrivacyPolicy = lazyWithReload('PrivacyPolicy', () => import('./pages/PrivacyPolicy'));
const RiskDisclaimer = lazyWithReload('RiskDisclaimer', () => import('./pages/RiskDisclaimer'));
const Pricing = lazyWithReload('Pricing', () => import('./pages/Pricing'));
const Features = lazyWithReload('Features', () => import('./pages/Features'));
const Security = lazyWithReload('Security', () => import('./pages/Security'));
const Integrations = lazyWithReload('Integrations', () => import('./pages/Integrations'));
const Nova = lazyWithReload('Nova', () => import('./pages/Nova'));
const PropFirmTraders = lazyWithReload('PropFirmTraders', () => import('./pages/PropFirmTraders'));
const About = lazyWithReload('About', () => import('./pages/About'));
const FAQ = lazyWithReload('FAQ', () => import('./pages/FAQ'));
const NotFound = lazyWithReload('NotFound', () => import('./pages/NotFound'));

/*
  Paths that render the public site even for somebody who is signed in.

  Missing from this list is not a routing miss, it is a 404: the route can
  exist in the public router and still be unreachable, because a signed-in
  visitor never reaches that router at all. /audit 404'd for exactly this
  reason while /pricing beside it worked.
*/
const PUBLIC_PATHS = [
  '/', '/auth', '/sales', '/terms', '/privacy', '/risk-disclaimer', '/payment', '/affiliates',
  '/pricing', '/features', '/security', '/nova-ai', '/for-prop-firm-traders', '/about', '/faq',
  '/audit', '/integrations',
];

function PublicLayout() {
  return (
    <div className="min-h-screen bg-black">
      <main>
        <Suspense fallback={<PageLoader fullScreen />}>
          <Routes>
            <Route path="/" element={<Sales />} />
            <Route path="/sales" element={<Sales />} />
            <Route path="/auth" element={<Auth />} />
            <Route path="/payment" element={<Payment />} />
            <Route path="/affiliates" element={<Affiliates />} />
            <Route path="/terms" element={<TermsOfService />} />
            <Route path="/privacy" element={<PrivacyPolicy />} />
            <Route path="/risk-disclaimer" element={<RiskDisclaimer />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/audit" element={<Audit />} />
            <Route path="/features" element={<Features />} />
            <Route path="/integrations" element={<Integrations />} />
            <Route path="/security" element={<Security />} />
            {/*
              /nova-ai, not /nova.

              /nova has been the in-app Nova Assistant's route since long
              before this page existed - it is what the sidebar links to and
              what the product tour steps through. Adding a marketing page at
              the same path, and listing it in PUBLIC_PATHS, made AppContent
              render the public layout for it and put the real Nova page out
              of reach entirely for signed-in users.
            */}
            <Route path="/nova-ai" element={<Nova />} />
            <Route path="/for-prop-firm-traders" element={<PropFirmTraders />} />
            <Route path="/about" element={<About />} />
            <Route path="/faq" element={<FAQ />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

function PrivateLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useToast();
  const { user, profile, loading, profileResolved, showWelcome, needsProfile, needsSubscription, isFirstTimeUser, setShowWelcome, setNeedsProfile, setNeedsSubscription, refreshProfile, refreshSubscription } = useAuth();

  /*
    Authorise the trial card while they are still here.

    Stripe validates a collected card for $0, which a prepaid card with
    nothing on it passes. The last cohort is what that costs: 17 of 22 trials
    never reached a successful charge. So the real amount is authorised and
    released the moment they land back, and a decline is said now - while
    they still have another card to hand - rather than a fortnight later in a
    failed-payment email.

    Deliberately not awaited by the render, and everything except an outright
    decline is silent, because there is nothing the member could do about the
    rest.

    It sits HERE, above every early return in this component, and that is not
    stylistic. It first went in beside justCompletedCheckout further down, at
    which point the loading and profile gates above could return before React
    ever reached it - so the hook count changed between renders and the whole
    dashboard died with "Rendered more hooks than during the previous render".
    Hooks run unconditionally or they do not run at all.
  */
  const justCompletedCheckout = new URLSearchParams(location.search).get('success') === 'true';

  useEffect(() => {
    if (!justCompletedCheckout || !user) return;
    /*
      Not cancelled on cleanup. The check can take ten seconds and the welcome
      animation clears ?success=true well before that, which re-runs this
      effect - so a decline used to be dropped without a word, leaving them in
      an app the database had just locked them out of.
    */
    verifyTrialCard().then((result) => {
      if (!result.declined) return;
      if (result.error) showToast(result.error, 'error');
      void refreshSubscription();
    });
  }, [justCompletedCheckout, user]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  /* Set when they choose "Continue free" on the upgrade screen, so it lets them in at once. */
  const [continuedFree, setContinuedFree] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const getFirstName = () => {
    if (profile?.first_name) return profile.first_name;
    if (user?.email) return user.email.split('@')[0];
    return 'User';
  };

  /*
    Hold the loader until it is actually known where this user belongs.

    `loading` only covers the first page load, where the profile is fetched
    before it clears. Signing up takes the other path: onAuthStateChange
    sets the user and then awaits the profile, so for that moment there is a
    user, no profile, and needsProfile still at its default - which reads as
    "signed in and complete", and drew the entire dashboard for an instant
    before the profile screen replaced it.

    A spinner for a fraction of a second is the honest thing to show while
    the answer is unknown. The alternative is showing the wrong screen
    confidently.
  */
  if (loading || (user && !profileResolved)) {
    return <PageLoader fullScreen />;
  }

  if (needsProfile && user) {
    return (
      <ProfileSetup
        user={user}
        onComplete={async () => {
          await refreshProfile();
          setNeedsProfile(false);
        }}
      />
    );
  }

  /*
    The three questions, between having an account and seeing a price.

    A gate rather than a route, because that is how this layout already
    works: profile setup, then subscription, then the app. Routing to
    /onboarding after signup put it in the PUBLIC router, which a
    signed-in user never reaches - so the first thing a new account saw
    was a 404. The gate also means it cannot be skipped by typing a URL
    and cannot be seen twice, both of which a route would have allowed.

    Ordered before the paywall deliberately. The questions are what make
    the price screen land: somebody who has just said revenge trading is
    costing them money has been shown the cooldown check thirty seconds
    before being asked to pay for it.

    Conditioned on needsSubscription as well as the answers, which is what
    keeps this to the funnel it was designed for. Every one of the 360
    accounts that already exist has no answers recorded, so without that
    condition the next thing a paying customer saw on login would be three
    questions they never asked for - an interruption to somebody who has
    already bought, in service of data about people who have not.
  */
  if (user && profile && needsSubscription && !profile.onboarding_completed_at) {
    return (
      <Suspense fallback={<PageLoader fullScreen />}>
        <Onboarding onComplete={refreshProfile} firstName={profile.first_name} />
      </Suspense>
    );
  }

  /*
    For free plan members the price screen is an offer, made once: after
    "Continue free" they go straight to the app from then on. Anyone who
    joined after the free plan closed (FREE_PLAN_CLOSED_AT) gets the price
    screen with no way round it.
  */
  const freeMember = isFreePlanMember(user);
  if (needsSubscription && user && profile && !(freeMember && (continuedFree || hasContinuedFree(user.id)))) {
    return (
      <Suspense fallback={<PageLoader fullScreen />}>
        <Payment
          onContinueFree={freeMember ? () => {
            markContinuedFree(user.id);
            setContinuedFree(true);
          } : undefined}
          onSubscriptionComplete={async () => {
            await refreshSubscription();
            setNeedsSubscription(false);
            setShowWelcome(true);
          }}
          isFirstTime={isFirstTimeUser}
        />
      </Suspense>
    );
  }

  /*
    Once a welcome is pending, the app must never render underneath it.

    This gate used to also require `profile`, but the dashboard below did
    not - so in the window where the user was set and the profile was still
    being fetched, this check failed, the app rendered, and the animation
    only appeared once the profile landed. That's the flash of dashboard
    before the welcome. Holding on the loader instead keeps the animation
    strictly first, and it still waits for the profile so the greeting uses
    the real first name rather than an email prefix.
  */
  /*
    Stripe sends people back to /dashboard?success=true, and nothing read it.

    setShowWelcome is only ever called from signIn, so the animation played
    for returning users signing in and never for the one person it was
    written for - the new user arriving for the first time, which is what its
    isFirstTime prop is about. Signing up does not call signIn, and neither
    does coming back from checkout, since that session is already
    authenticated. So paying dropped you straight onto the dashboard and into
    the tour with no welcome at all.

    Read during render rather than set from an effect: an effect runs after
    the first paint, so the dashboard would flash before the animation
    covered it - the exact problem the profile gate below was added to fix.
  */

  if ((showWelcome || justCompletedCheckout) && user) {
    if (!profile) {
      return <PageLoader fullScreen />;
    }
    return (
      <WelcomeAnimation
        firstName={getFirstName()}
        /*
          isFirstTimeUser is React state set only inside signUp, and Stripe
          checkout is a full navigation away and back - so it is gone by the
          time someone returns from paying, and a brand new account was
          greeted with "Welcome Back" on its very first entry.

          tour_completed is the durable version of the same fact, already on
          the profile and already fetched. tourContext gates on it for exactly
          this reason, having been caught by transient state once before;
          replaying the tour only changes local state, never this column, so
          it stays a reliable "has never been onboarded" signal.
        */
        isFirstTime={isFirstTimeUser || !profile.tour_completed}
        onComplete={() => {
          setShowWelcome(false);
          // Drop ?success=true, or refreshing the dashboard would replay the
          // welcome every time.
          if (justCompletedCheckout) {
            navigate(location.pathname, { replace: true });
          }
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-black">
      <div className="flex">
        <Sidebar
          onCollapseChange={setSidebarCollapsed}
          mobileOpen={mobileMenuOpen}
          onMobileClose={() => setMobileMenuOpen(false)}
        />
        <div className="flex-1 w-full">
          <Header
            sidebarCollapsed={sidebarCollapsed}
            sidebarOpen={mobileMenuOpen}
            onMenuClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          />
          {/*
            Inside main's top padding rather than above the header, because
            the header is fixed - a banner placed above it would sit behind
            it. Here it pushes the page content down instead, and scrolls
            away as the user reads, which is right for a warning that is
            informative rather than blocking.
          */}
          <main className="pt-16">
            <Suspense fallback={<PageLoader className="min-h-[calc(100vh-4rem)]" />}>
              <Routes>
                <Route path="/dashboard" element={<PrivateRoute><Dashboard /></PrivateRoute>} />
                <Route path="/journal" element={<PrivateRoute><Journal /></PrivateRoute>} />
                <Route path="/analytics" element={<PrivateRoute requirePaid="analytics"><Analytics /></PrivateRoute>} />
                <Route path="/calendar" element={<PrivateRoute requirePaid="calendar"><Calendar /></PrivateRoute>} />
                <Route path="/settings" element={<PrivateRoute><Settings /></PrivateRoute>} />
                <Route path="/profile" element={<PrivateRoute><Profile /></PrivateRoute>} />
                <Route path="/nova" element={<PrivateRoute requirePaid="nova"><NovaAssistant /></PrivateRoute>} />
                <Route path="/trade-logs" element={<PrivateRoute><TradeLogs /></PrivateRoute>} />
                <Route path="/checklists" element={<PrivateRoute><Checklists /></PrivateRoute>} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </main>
          <TourOverlay />
        </div>
      </div>
      <TourNavigationSetter navigate={navigate} />
    </div>
  );
}

function AppContent() {
  const location = useLocation();
  const { user, loading: authLoading } = useAuth();
  const pathname = location.pathname.replace(/\/$/, '') || '/';
  const isPublicPage = PUBLIC_PATHS.includes(pathname);

  // Wait for the auth check to settle, otherwise every returning user is
  // briefly reported as logged out on load and the segment is wrong.
  useEffect(() => {
    if (authLoading) return;
    setAuthState(!!user);
    // Tie activity to an account so retention/churn is readable per user;
    // reset on sign-out so the next person on a shared device isn't merged
    // into the previous one's history.
    if (user) identifyUser(user.id); else resetUser();
  }, [user, authLoading]);

  /*
    Report each route change to GA4. In a single-page app the browser
    performs exactly one document load, so GA's built-in pageview would
    record the landing page and nothing after it - every navigation from
    the landing page into signup, payment or the dashboard would be
    invisible, which is precisely the funnel worth measuring.
  */
  useEffect(() => {
    // The public/private split already computed above is exactly the
    // marketing-vs-app boundary, so reuse it rather than maintaining a
    // second list that could drift out of step with routing.
    const pageType = isPublicPage ? 'marketing' : 'app';
    trackPageView(location.pathname + location.search, pageType);
    captureAppPageView(location.pathname + location.search, pageType);
  }, [location.pathname, location.search, isPublicPage]);

  /*
    Mounted here rather than inside a layout so it shows on every route -
    somebody can land on /privacy or /auth first, and the rule applies there
    exactly as it does on the landing page.
  */
  return (
    <>
      <ScrollToTop />
      {isPublicPage ? <PublicLayout /> : <PrivateLayout />}
      <CookieConsent />
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <PreferencesProvider>
        <DataSyncProvider>
          <AccountProvider>
            <DateRangeProvider>
              <ToastProvider>
                <NovaProvider>
                  <TourProvider>
                    <AppContent />
                  </TourProvider>
                </NovaProvider>
              </ToastProvider>
            </DateRangeProvider>
          </AccountProvider>
        </DataSyncProvider>
      </PreferencesProvider>
    </AuthProvider>
  );
}

export default App;
