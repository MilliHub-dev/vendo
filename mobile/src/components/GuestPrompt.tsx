import { useRouter } from 'expo-router';

import { Button, EmptyState } from '@/components/ui';

/** Shown to guests in place of screens that need an account (orders, dispatch, profile). */
export function GuestPrompt({ art, title, description }: { art: number; title: string; description: string }) {
  const router = useRouter();
  return (
    <EmptyState
      art={art}
      title={title}
      description={description}
      action={<Button title="Sign in or create account" onPress={() => router.push('/email')} />}
    />
  );
}
