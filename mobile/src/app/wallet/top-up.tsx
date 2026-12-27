import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useBankAccount } from '@/api/bankTransfer';
import { useTopUp } from '@/api/queries';
import type { TopUpChannel } from '@/api/types';
import { Button, Chip, Input, Screen, Segmented, Text } from '@/components/ui';
import { formatNaira, nairaToKobo } from '@/lib/money';
import { spacing } from '@/theme';

const presets = [1000, 2000, 5000, 10000];
const MIN_NAIRA = 100;

export default function TopUpScreen() {
  const router = useRouter();
  const topUp = useTopUp();
  const [amount, setAmount] = useState('');
  const bank = useBankAccount();
  const [how, setHow] = useState<'online' | 'transfer'>('transfer');
  // bank transfer comes first and is chosen unless it's switched off
  const byTransfer = how === 'transfer' && Boolean(bank.data);
  // Whop's checkout offers card, transfer and OPay itself
  const channel: TopUpChannel = 'card';
  const naira = Number(amount.replace(/[^\d]/g, ''));
  const valid = naira >= MIN_NAIRA;

  return (
    <Screen
      footer={
        <Button
          title={valid ? `${byTransfer ? 'Transfer' : 'Pay'} ${formatNaira(nairaToKobo(naira))}` : 'Enter an amount'}
          disabled={!valid}
          loading={topUp.isPending}
          onPress={() =>
            byTransfer
              ? router.replace({ pathname: '/bank-transfer', params: { topUpKobo: String(nairaToKobo(naira)) } })
              : topUp.mutate({ amountKobo: nairaToKobo(naira), channel }, { onSuccess: () => router.back() })
          }
        />
      }>
      <Input
        label="Amount"
        placeholder="0"
        value={amount}
        onChangeText={(t) => setAmount(t.replace(/[^\d]/g, ''))}
        keyboardType="number-pad"
        left={<Text variant="heading">₦</Text>}
        style={{ fontSize: 22 }}
        error={amount && !valid ? `The minimum top-up is ₦${MIN_NAIRA}` : null}
      />
      <View style={styles.presets}>
        {presets.map((p) => (
          <Chip key={p} label={formatNaira(nairaToKobo(p))} selected={naira === p} onPress={() => setAmount(String(p))} />
        ))}
      </View>

      {bank.data ? (
        <Segmented
          value={how}
          onChange={setHow}
          options={[
            { value: 'transfer', label: 'Bank transfer' },
            { value: 'online', label: 'Pay online' },
          ]}
        />
      ) : null}
      {topUp.isError ? <Text color="danger">{topUp.error.message}</Text> : null}
      <Text variant="small" color="subtle" center>
        {byTransfer
          ? `You’ll send it to Vendo’s ${bank.data!.bankName} account. Your wallet is topped up once we see the money, usually within 30 minutes.`
          : 'You’ll pay by card, bank transfer or OPay on Whop’s secure checkout.'}
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
