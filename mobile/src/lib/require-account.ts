import { useRouter } from 'expo-router';
import { useCallback } from 'react';

import { confirm } from '@/store/confirm';
import { useSession } from '@/store/session';

/**
 * Guards actions that need an account. Signed in: runs the action. Guest: asks them to sign in
 * (or create an account) and opens the email step; their cart is kept, and when sign-in finishes
 * the auth screens close and they land back where they were.
 */
export function useRequireAccount() {
  const router = useRouter();
  return useCallback(
    (message: string, action?: () => void) => {
      const { token, user } = useSession.getState();
      if (token && user) return action?.();
      confirm({
        title: 'Sign in to continue',
        message: `${message} It only takes a minute — we email you a code, no password needed.`,
        confirmLabel: 'Sign in or create account',
        cancelLabel: 'Not now',
        onConfirm: () => router.push('/email'),
      });
    },
    [router],
  );
}
