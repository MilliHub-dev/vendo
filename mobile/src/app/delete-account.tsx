import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { api } from '@/api/client';
import { useMe } from '@/api/queries';
import { Button, Input, Screen, Text } from '@/components/ui';
import { confirm } from '@/store/confirm';
import { useSession } from '@/store/session';
import { radius, spacing, useTheme } from '@/theme';

const LENGTH = 6;
const RESEND_SECONDS = 30;

/**
 * Delete account: the server wants a fresh sign-in code, so we email one to the account's
 * address, then send it with the deletion request. On success the account is deactivated
 * and the user is signed out (the root layout swaps back to the sign-in screens).
 */
export default function DeleteAccountScreen() {
  const me = useMe();
  if (!me.data) return <Screen scroll={false}>{me.isPending ? <ActivityIndicator /> : <Text color="danger">Couldn’t load your profile.</Text>}</Screen>;
  if (!me.data.email) return <Screen><Text>Your account has no email address, so we can’t send a confirmation code. Message support on WhatsApp to delete your account.</Text></Screen>;
  return <DeleteAccountForm email={me.data.email} />;
}

function DeleteAccountForm({ email }: { email: string }) {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const signOut = useSession((s) => s.signOut);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (seconds <= 0) return;
    const t = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [seconds]);

  const sendCode = useMutation({
    mutationFn: () => api.requestCode(email),
    onSuccess: () => {
      setCodeSent(true);
      setSeconds(RESEND_SECONDS);
      remove.reset();
    },
  });

  const remove = useMutation({
    mutationFn: () => api.deleteAccount(code, reason),
    onSuccess: () => {
      queryClient.clear();
      signOut(); // also clears the cart and saved addresses on this device
    },
    onError: () => setCode(''),
  });

  const submit = () =>
    confirm({
      title: 'Delete your account?',
      message: 'Your account will be deactivated straight away and then permanently deleted. This can’t be undone.',
      confirmLabel: 'Delete account',
      cancelLabel: 'Keep my account',
      destructive: true,
      onConfirm: () => remove.mutate(),
    });

  return (
    <Screen
      footer={
        codeSent ? (
          <Button title="Delete my account" disabled={code.length < LENGTH} loading={remove.isPending} onPress={submit} style={{ backgroundColor: colors.danger }} />
        ) : (
          <Button title="Email me a code" loading={sendCode.isPending} onPress={() => sendCode.mutate()} />
        )
      }>
      <View style={[styles.warning, { backgroundColor: colors.surface, borderColor: colors.danger }]}>
        <TriangleAlert size={22} color={colors.danger} />
        <View style={{ flex: 1, gap: spacing.xs }}>
          <Text variant="bodyMedium" color="heading">
            This is permanent
          </Text>
          <Text variant="small" color="muted">
            Deleting your account removes your profile, saved addresses and order history from Vendo. You won’t be able to sign in again with this account.
          </Text>
        </View>
      </View>

      <Text variant="small" color="muted">
        Before you can delete your account, any active orders must be finished and any pending refunds settled. If you still have money in your wallet, message support on WhatsApp first.
      </Text>

      {codeSent ? (
        <>
          <Text>
            We emailed a 6-digit code to{' '}
            <Text variant="bodyMedium" color="heading">
              {email}
            </Text>
            . Enter it to confirm.
          </Text>
          <Input
            label="Confirmation code"
            value={code}
            onChangeText={(t) => {
              setCode(t.replace(/\D/g, '').slice(0, LENGTH));
              if (remove.isError) remove.reset();
            }}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={LENGTH}
            autoFocus
          />
          <Input label="Why are you leaving? (optional)" value={reason} onChangeText={setReason} maxLength={500} multiline />
          <Button title={seconds > 0 ? `Resend code in ${seconds}s` : 'Resend code'} variant="secondary" disabled={seconds > 0} loading={sendCode.isPending} onPress={() => sendCode.mutate()} />
        </>
      ) : (
        <Text>
          To confirm it’s you, we’ll email a code to{' '}
          <Text variant="bodyMedium" color="heading">
            {email}
          </Text>
          .
        </Text>
      )}

      {sendCode.isError ? <Text color="danger">{sendCode.error.message}</Text> : null}
      {remove.isError ? (
        <Text color="danger" accessibilityLiveRegion="polite">
          {remove.error.message}
        </Text>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  warning: { flexDirection: 'row', gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg, borderWidth: 1 },
});
