import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { User } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { fetchFreePlanMembership } from './freePlan';

const ADMIN_EMAILS = [
  'brandon.jasaraj10@gmail.com',
  'imbrandonski@gmail.com',
];

const ADMIN_USER_IDS = [
  '5a1346b7-f0b8-4c9f-ab38-d51ac9882c63',
];

type UserProfile = {
  first_name: string | null;
  last_name: string | null;
  // Selected by the profile query and used to tell a genuinely new user
  // from a returning one; declaring it keeps the type honest about the row.
  tour_completed?: boolean | null;
  /*
    When the three signup questions were answered. Null on every account
    that predates them, and on anybody who has not reached the end - which
    is exactly the test the onboarding gate makes, so it is selected with
    the rest of the profile rather than fetched separately.
  */
  onboarding_completed_at?: string | null;
  /*
    Which of the four struggles they picked on question three.

    Selected here rather than fetched where it is used because the paywall
    headline depends on it, and a second round trip on the screen that takes
    the money is a second chance to be slow. Null for every account that
    predates the questions, and for anyone who closed the tab before three.
  */
  onboarding_struggle?: string | null;
};

type AuthContextType = {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  showWelcome: boolean;
  needsProfile: boolean;
  profileResolved: boolean;
  needsSubscription: boolean;
  /*
    Whether this person is on the free_plan_members list - they actually got
    the free plan before it closed to new signups, so they keep it.
  */
  freePlanMember: boolean;
  /* No subscription, but a free plan member: the free plan, not the paywall. */
  onFreePlan: boolean;
  /*
    When a failed payment's grace period runs out, or null when there isn't
    one. checkSubscription already reads this column to decide access; it was
    collapsing it to a yes/no and throwing the date away, so nothing could
    tell the user their access is running out.
  */
  /*
    True when the subscription exists but its last payment failed. Distinct
    from "never subscribed": without a grace period a failed card now blocks
    access immediately, and these people must be offered a card update rather
    than a fresh plan - buying again would leave two subscriptions in Stripe
    and charge them twice.
  */
  pastDue: boolean;
  /*
    True when the subscription ended because the card failed - usually the
    card check declining a new trial. The price screen says so; without it
    they see the plans again with no idea why, and read it as a broken app.
  */
  cardDeclined: boolean;
  isFirstTimeUser: boolean;
  setShowWelcome: (show: boolean) => void;
  setNeedsProfile: (needs: boolean) => void;
  setNeedsSubscription: (needs: boolean) => void;
  setIsFirstTimeUser: (isFirst: boolean) => void;
  refreshProfile: () => Promise<void>;
  refreshSubscription: () => Promise<void>;
  signIn: (email: string, password: string, captchaToken?: string) => Promise<void>;
  signUp: (email: string, password: string, captchaToken?: string) => Promise<void>;
  signOut: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [showWelcome, setShowWelcome] = useState(false);
  const [needsProfile, setNeedsProfile] = useState(false);
  /*
    Whether the profile has been looked up for whoever is signed in now.

    onAuthStateChange sets the user synchronously and then awaits the
    profile, so between those two there is a user, no profile, and
    needsProfile still reading its default of false - which is indis-
    tinguishable from "signed in, profile complete". The layout took that
    at face value and drew the whole dashboard, so signing up flashed the
    app shell greeting you by your email prefix before the profile screen
    appeared.

    Starts false, and is only true once a lookup has actually finished.
  */
  const [profileResolved, setProfileResolved] = useState(false);
  /*
    Who the resolved profile belongs to.

    A ref rather than state because it is read inside the auth subscription,
    which closes over its values once - state here would be permanently
    stale and the comparison below would never be true.
  */
  const resolvedForUser = useRef<string | null>(null);
  const [needsSubscription, setNeedsSubscription] = useState(false);
  const [freePlanMember, setFreePlanMember] = useState(false);
  const [pastDue, setPastDue] = useState(false);
  const [cardDeclined, setCardDeclined] = useState(false);
  const [isFirstTimeUser, setIsFirstTimeUser] = useState(false);

  const handleSignOut = async () => {
    try {
      await supabase.auth.signOut();
      setUser(null);
      setProfile(null);
      setNeedsProfile(false);
      setNeedsSubscription(false);
      setFreePlanMember(false);
      setIsFirstTimeUser(false);
    } catch (error) {
      console.error('Error signing out:', error);
    }
  };

  const fetchProfile = async (userId: string) => {
    try {
      const { data, error } = await supabase
        .from('user_profiles')
        .select('first_name, last_name, tour_completed, onboarding_completed_at, onboarding_struggle')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;

      if (data && data.first_name) {
        setProfile(data);
        setNeedsProfile(false);
      } else {
        setProfile(null);
        setNeedsProfile(true);
      }
    } catch (error) {
      console.error('Error fetching profile:', error);
      setProfile(null);
      setNeedsProfile(true);
    } finally {
      /* Even a failed lookup is a decision - it means "ask them again". */
      setProfileResolved(true);
    }
  };

  const refreshProfile = async () => {
    if (user) {
      await fetchProfile(user.id);
    }
  };

  /*
    Paid access first; only people without it are looked up on the free plan
    list. Both are settled before this returns, so the caller's
    setNeedsSubscription lands together with the membership and a member
    never sees the price screen flash up.
  */
  const checkSubscription = async (userId: string, userEmail?: string): Promise<boolean> => {
    const hasAccess = await checkPaidAccess(userId, userEmail);
    setFreePlanMember(hasAccess ? false : await fetchFreePlanMembership(userId));
    return hasAccess;
  };

  const checkPaidAccess = async (userId: string, userEmail?: string): Promise<boolean> => {
    try {
      if (
        (userEmail && ADMIN_EMAILS.includes(userEmail.toLowerCase())) ||
        ADMIN_USER_IDS.includes(userId)
      ) {
        return true;
      }

      const { data, error } = await supabase
        .from('subscriptions')
        .select('status, current_period_end, cancellation_reason')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        setPastDue(false);
        setCardDeclined(false);
        return false;
      }

      const now = new Date();
      const currentPeriodEnd = data.current_period_end ? new Date(data.current_period_end) : null;

      setPastDue(data.status === 'past_due');
      setCardDeclined(data.status === 'canceled' && data.cancellation_reason === 'payment_failed');

      if (data.status === 'active' || data.status === 'trialing') {
        return true;
      }

      /*
        Same rule as has_active_subscription() and PrivateRoute: somebody who
        cancelled keeps the time they paid for, somebody whose card failed
        does not. Leaving this out let them into the app shell while the
        database refused their data and the page guard bounced every page
        back to the price screen - which they reported as a dashboard that
        would not load.
      */
      const endedForNonPayment = data.cancellation_reason === 'payment_failed' ||
        data.cancellation_reason === 'payment_disputed';

      if (data.status === 'canceled' && currentPeriodEnd && now < currentPeriodEnd && !endedForNonPayment) {
        return true;
      }

      return false;
    } catch (error) {
      console.error('Error checking subscription:', error);
      return false;
    }
  };

  const refreshSubscription = async () => {
    if (user) {
      const hasAccess = await checkSubscription(user.id, user.email);
      setNeedsSubscription(!hasAccess);
    }
  };

  useEffect(() => {
    const initializeAuth = async () => {
      try {
        // Try to refresh the session first to ensure it's valid
        const { data: { session: refreshedSession }, error: refreshError } = await supabase.auth.refreshSession();

        let currentSession = refreshedSession;

        // If refresh fails, try to get the current session
        if (refreshError || !currentSession) {
          const { data: { session }, error } = await supabase.auth.getSession();

          if (error) {
            console.error('Session retrieval error:', error);
            await handleSignOut();
            setLoading(false);
            return;
          }

          currentSession = session;
        }

        const currentUser = currentSession?.user ?? null;
        setUser(currentUser);
        if (currentUser) {
          resolvedForUser.current = currentUser.id;
          await fetchProfile(currentUser.id);
          const hasAccess = await checkSubscription(currentUser.id, currentUser.email);
          setNeedsSubscription(!hasAccess);
        }
      } catch (error) {
        console.error('Auth initialization error:', error);
        await handleSignOut();
      } finally {
        setLoading(false);
      }
    };

    initializeAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      (async () => {
        const currentUser = session?.user ?? null;
        setUser(currentUser);
        if (currentUser) {
          /*
            Only a DIFFERENT person invalidates what is already known.

            This used to clear the flag on every auth event, and a token
            refresh is an auth event - fired by the 30-minute timer and, far
            more often, by the focus and visibilitychange handlers below. So
            clicking back into the window dropped the layout to its loader,
            which unmounted whatever was on screen and remounted it fresh.

            On the onboarding questions that meant answering question one,
            clicking into the window, and being asked question one again. It
            was reported as the questions repeating, and it was: the
            component's step counter had been reset by a token refresh that
            changed nothing about who was signed in.

            The profile and subscription are still re-read on every event -
            that is how a subscription bought in another tab gets noticed -
            but re-reading them no longer tears the screen down.
          */
          const isDifferentUser = resolvedForUser.current !== currentUser.id;
          if (isDifferentUser) setProfileResolved(false);
          resolvedForUser.current = currentUser.id;
          await fetchProfile(currentUser.id);
          const hasAccess = await checkSubscription(currentUser.id, currentUser.email);
          setNeedsSubscription(!hasAccess);
        } else {
          setProfile(null);
          setNeedsProfile(false);
          setNeedsSubscription(false);
          /* Nobody signed in, so there is nothing left to wait for. */
          resolvedForUser.current = null;
          setProfileResolved(true);
        }
      })();
    });

    /*
      Refresh every 30 minutes so the access token never expires mid-session.

      The important part is what happens when the refresh FAILS. This used to
      catch the error, log it, and carry on - which left a session in
      localStorage that the server had already forgotten. getSession() reads
      that store without asking anybody, so the app went on believing it was
      signed in and handing a dead token to edge functions, which rejected it.

      Seen in production on 2026-09-13: signing in as a second account in the
      same browser retired the first session, and "Organize with Nova"
      answered "Nova could not organize that note" for half an hour. The auth
      log told the real story - /token returning refresh_token_not_found, then
      /user returning session_not_found - while the app showed no sign of
      being logged out at all.

      A refresh token the server does not recognise means the session is over.
      The only honest response is to end it here too, which puts the user on
      the sign-in screen instead of leaving them in a broken one.
    */
    const SESSION_IS_GONE = ['refresh_token_not_found', 'session_not_found', 'refresh_token_already_used'];

    const refreshNow = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;

        const { error } = await supabase.auth.refreshSession();
        if (!error) return;

        const code = (error as { code?: string }).code ?? '';
        if (SESSION_IS_GONE.includes(code) || error.status === 400 || error.status === 403) {
          console.warn('Session is no longer valid on the server; signing out.', code || error.message);
          await supabase.auth.signOut();
          return;
        }
        // Anything else - a network blip, the auth service having a moment -
        // is not evidence the session is dead, so leave it alone and try
        // again on the next tick.
        console.error('Could not refresh the session:', error.message);
      } catch (error) {
        console.error('Error refreshing session:', error);
      }
    };

    const refreshInterval = setInterval(refreshNow, 30 * 60 * 1000); // 30 minutes

    /*
      And again whenever the tab comes back, which the interval alone cannot
      cover.

      Browsers throttle timers in background tabs and stop them entirely while
      the machine sleeps, so a 30-minute interval does not run on a laptop
      that was shut overnight. What happens next is that the first thing the
      user does on returning goes out carrying a token that expired hours ago,
      fails, and then works a few minutes later once the interval finally
      catches up.

      Reported exactly that way: Nova refusing to organise a voice note first
      thing in the morning, then behaving normally a couple of minutes later,
      on a tab that had been open since the night before.

      visibilitychange covers switching back to the tab; focus covers
      returning to the window with the tab already frontmost. Both are cheap -
      refreshSession is a no-op when the token is still fresh.
    */
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refreshNow();
    };

    document.addEventListener('visibilitychange', refreshIfVisible);
    window.addEventListener('focus', refreshIfVisible);

    return () => {
      subscription.unsubscribe();
      clearInterval(refreshInterval);
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.removeEventListener('focus', refreshIfVisible);
    };
  }, []);

  const signIn = async (email: string, password: string, captchaToken?: string) => {
    const maxRetries = 2;
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
          options: { captchaToken },
        });
        if (error) throw error;
        setUser(data.user);
        setShowWelcome(true);
        return;
      } catch (error: any) {
        lastError = error;
        const isNetworkError = error?.message === 'Failed to fetch' ||
          error?.message?.includes('NetworkError') ||
          error?.message?.includes('network') ||
          error?.name === 'TypeError';

        if (isNetworkError && attempt < maxRetries) {
          await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }

        if (isNetworkError) {
          throw new Error('Unable to connect to the server. Please check your internet connection and try again.');
        }

        console.error('Sign in error:', error);
        throw error;
      }
    }

    throw lastError;
  };

  const signUp = async (email: string, password: string, captchaToken?: string) => {
    const maxRetries = 2;
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { captchaToken },
        });
        if (error) throw error;
        setUser(data.user);
        setIsFirstTimeUser(true);
        setNeedsSubscription(true);
        return;
      } catch (error: any) {
        lastError = error;
        const isNetworkError = error?.message === 'Failed to fetch' ||
          error?.message?.includes('NetworkError') ||
          error?.message?.includes('network') ||
          error?.name === 'TypeError';

        if (isNetworkError && attempt < maxRetries) {
          await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }

        if (isNetworkError) {
          throw new Error('Unable to connect to the server. Please check your internet connection and try again.');
        }

        console.error('Sign up error:', error);
        throw error;
      }
    }

    throw lastError;
  };

  const signOut = async () => {
    await handleSignOut();
  };

  const onFreePlan = needsSubscription && freePlanMember;

  return (
    <AuthContext.Provider value={{ user, profile, loading, profileResolved, showWelcome, needsProfile, needsSubscription, freePlanMember, onFreePlan, pastDue, cardDeclined, isFirstTimeUser, setShowWelcome, setNeedsProfile, setNeedsSubscription, setIsFirstTimeUser, refreshProfile, refreshSubscription, signIn, signUp, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}