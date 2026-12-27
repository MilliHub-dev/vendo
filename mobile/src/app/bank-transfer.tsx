import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useMarkSent, useOpenTransfer, useTransfer, type BankTransfer, type TransferFor } from '@/api/bankTransfer';
import { idempotencyKey } from '@/api/http/request';
import { Badge, Button, Card, Input, Screen, Text } from '@/components/ui';
import { formatNaira } from '@/lib/money';
import { spacing, useTheme } from '@/theme';

/**
 * Shows Vendo's account, the exact amount and a code for the narration, then waits while Vendo checks the bank.
 * Opened with ?orderId=…, ?topUpKobo=… or ?dealRef=….
 */
export default function BankTransferScreen() {
  const params = useLocalSearchParams<{ orderId?: string; topUpKobo?: string; dealRef?: string }>();
  // one key per visit, so a retry returns the same transfer instead of starting another
  const [key] = useState(idempotencyKey);
  const { orderId, topUpKobo, dealRef } = params;
  const target = useMemo<TransferFor | null>(
    () => (orderId ? { orderId } : topUpKobo ? { topUpKobo: Number(topUpKobo), key } : dealRef ? { dealRef, key } : null),
    [orderId, topUpKobo, dealRef, key],
  );
  const open = useOpenTransfer();
  const started = useRef(false);
  useEffect(() => {
    if (target && !started.current) { started.current = true; open.mutate(target); }
  }, [target, open]);
  const live = useTransfer(open.data?.id ?? null);
  const transfer = live.data ?? open.data;

  if (!target) return <Screen><Text color="danger">Nothing to pay for.</Text></Screen>;
  if (open.isError) {
    return (
      <Screen footer={<Button title="Try again" onPress={() => open.mutate(target)} />}>
        <Text color="danger">{open.error.message}</Text>
      </Screen>
    );
  }
  if (!transfer) return <Screen><Text color="muted">Getting the account details…</Text></Screen>;
  return <TransferDetails transfer={transfer} onRestart={() => open.mutate(target)} restarting={open.isPending} />;
}

function TransferDetails({ transfer: t, onRestart, restarting }: { transfer: BankTransfer; onRestart: () => void; restarting: boolean }) {
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const sent = useMarkSent();
  const [sender, setSender] = useState('');
  const left = useCountdown(t.expiresAt);

  // once confirmed, everything that shows a balance, an order or a deal is out of date
  useEffect(() => {
    if (t.status !== 'confirmed') return;
    client.invalidateQueries({ queryKey: ['orders'] });
    client.invalidateQueries({ queryKey: ['wallet'] });
    client.invalidateQueries({ queryKey: ['safepay'] });
    if (t.orderId) client.invalidateQueries({ queryKey: ['order', t.orderId] });
  }, [t.status, t.orderId, client]);

  const finish = () => {
    if (t.orderId) router.replace({ pathname: '/order/[id]', params: { id: t.orderId } });
    else if (t.dealRef) router.replace({ pathname: '/pay/[ref]', params: { ref: t.dealRef } });
    else router.replace('/wallet');
  };

  if (t.status === 'confirmed') {
    return (
      <Screen footer={<Button title={t.orderId ? 'View order' : t.dealRef ? 'View deal' : 'Go to wallet'} onPress={finish} />}>
        <Badge label="Payment received" tone="success" />
        <Text variant="title">We’ve received your {formatNaira(t.amountKobo)}</Text>
        <Text color="muted">{t.purpose === 'top_up' ? 'Your wallet has been topped up.' : t.purpose === 'safepay' ? 'Your money is held safely until you accept the item.' : 'Your order is on its way to being prepared.'}</Text>
      </Screen>
    );
  }
  if (t.status === 'rejected') {
    return (
      <Screen footer={<Button title="Start a new transfer" loading={restarting} onPress={onRestart} />}>
        <Badge label="Not found" tone="danger" />
        <Text variant="title">We couldn’t find your transfer</Text>
        {t.rejectReason ? <Text>{t.rejectReason}</Text> : null}
        <Text color="muted">If money left your account, contact Vendo support with your bank receipt and the code {t.code}. Don’t send the money again.</Text>
      </Screen>
    );
  }
  if (t.status === 'checking') {
    return (
      <Screen footer={<Button title="Done" variant="secondary" onPress={() => router.back()} />}>
        <Badge label="Checking" tone="warning" />
        <Text variant="title">Vendo is checking for your transfer</Text>
        <Text color="muted">
          We confirm transfers by hand when the money shows in our account, usually within 5 to 30 minutes, sometimes longer at night. This screen updates by itself, and we’ll notify you.
        </Text>
        <Card style={styles.card}>
          <Line label="Amount" value={formatNaira(t.amountKobo)} />
          <Line label="Code" value={t.code} />
        </Card>
        <Text variant="small" color="subtle">Don’t send it again. If it hasn’t been confirmed after a few hours, contact support with your receipt.</Text>
      </Screen>
    );
  }
  if (t.status === 'expired') {
    return (
      <Screen
        footer={
          <View style={{ gap: spacing.sm }}>
            <Button title="Get the details again" loading={restarting} onPress={onRestart} />
            <Button title="I already sent it" variant="secondary" loading={sent.isPending} onPress={() => sent.mutate({ id: t.id })} />
            {sent.isError ? <Text color="danger">{sent.error.message}</Text> : null}
          </View>
        }>
        <Badge label="Time ran out" tone="muted" />
        <Text variant="title">The time to transfer ran out</Text>
        <Text color="muted">If you haven’t sent the money yet, get the details again. If you already sent it, tell us so Vendo looks for it.</Text>
        <Card style={styles.card}>
          <Line label="Amount" value={formatNaira(t.amountKobo)} />
          <Line label="Code" value={t.code} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen
      footer={
        <View style={{ gap: spacing.sm }}>
          <Button title="I’ve sent it" loading={sent.isPending} onPress={() => sent.mutate({ id: t.id, senderName: sender.trim().length >= 2 ? sender.trim() : undefined })} />
          {sent.isError ? <Text color="danger">{sent.error.message}</Text> : null}
        </View>
      }>
      <Text variant="title">Transfer {formatNaira(t.amountKobo)}</Text>
      <Text color="muted">From your bank app, send exactly this amount to Vendo’s account below. Press and hold a detail to copy it.</Text>
      <Card style={styles.card}>
        <Line label="Bank" value={t.account.bankName} />
        <Line label="Account number" value={t.account.accountNumber} big />
        <Line label="Account name" value={t.account.accountName} />
        <Line label="Amount" value={formatNaira(t.amountKobo)} big />
      </Card>
      <Card style={[styles.card, { borderColor: colors.primary }]}>
        <Text variant="smallMedium" color="muted">Write this code in the narration (description)</Text>
        <Text variant="display" selectable style={styles.code}>{t.code}</Text>
        <Text variant="small" color="subtle">It’s how we match your money to your payment.</Text>
      </Card>
      <Text variant="small" color={left.urgent ? 'danger' : 'muted'}>{left.text}</Text>
      <Input label="Name on the account you’re sending from (optional)" value={sender} onChangeText={setSender} placeholder="e.g. Ada Okafor" autoCapitalize="words" />
      <Text variant="small" color="subtle">
        Only tap “I’ve sent it” after the transfer goes through. Vendo checks every transfer in our account before confirming; a screenshot isn’t needed.
      </Text>
    </Screen>
  );
}

function Line({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <View style={styles.line}>
      <Text variant="small" color="muted">{label}</Text>
      <Text variant={big ? 'heading' : 'bodyMedium'} selectable>{value}</Text>
    </View>
  );
}

function useCountdown(iso: string) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const ms = Math.max(0, new Date(iso).getTime() - now);
  const minutes = Math.floor(ms / 60_000), seconds = Math.floor((ms % 60_000) / 1000);
  return { text: ms ? `Send it within ${minutes}:${String(seconds).padStart(2, '0')}` : 'Time is up. If you’ve sent it, tap “I’ve sent it”.', urgent: ms < 5 * 60_000 };
}

const styles = StyleSheet.create({
  card: { gap: spacing.md },
  line: { gap: 2 },
  code: { letterSpacing: 2 },
});
