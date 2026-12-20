import { useRouter } from 'expo-router';
import { ChevronDown, Landmark } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useBanks, usePayoutBank, useSavePayoutBank } from '@/api/safepay';
import { Button, Card, Input, Screen, Sheet, Text } from '@/components/ui';
import { radius, spacing, useTheme } from '@/theme';

/** Where Vendo pays a seller when a deal is released. Checked with the bank before it's saved. */
export default function PayoutBankScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const saved = usePayoutBank();
  const banks = useBanks();
  const save = useSavePayoutBank();
  const [bank, setBank] = useState<{ code: string; name: string } | null>(null);
  const [account, setAccount] = useState('');
  const [picker, setPicker] = useState(false);
  const [touched, setTouched] = useState(false);

  const errors = {
    bank: !bank ? 'Choose your bank' : null,
    account: !/^\d{10}$/.test(account) ? 'Enter your 10-digit account number' : null,
  };
  const submit = () => {
    setTouched(true);
    if (errors.bank || errors.account) return;
    save.mutate({ bankCode: bank!.code, accountNumber: account }, { onSuccess: () => router.back() });
  };
  const savedBankName = saved.data ? (banks.data?.find((b) => b.code === saved.data!.bankCode)?.name ?? 'Bank') : null;

  if (saved.isPending) return <Screen scroll={false}><ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xxl }} /></Screen>;

  return (
    <Screen footer={<Button title={saved.data ? 'Change account' : 'Save account'} loading={save.isPending} onPress={submit} />}>
      <Text color="muted">When a buyer accepts an item, or the checking time ends, Vendo sends what you’re owed to this account.</Text>

      {saved.data ? (
        <Card>
          <View style={styles.row}>
            <Landmark size={20} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text variant="bodyMedium">{saved.data.accountName}</Text>
              <Text variant="small" color="muted">
                {savedBankName} ••••{saved.data.lastFour}
              </Text>
            </View>
          </View>
        </Card>
      ) : null}

      <Text variant="heading">{saved.data ? 'Use a different account' : 'Your bank account'}</Text>
      <View style={{ gap: spacing.xs }}>
        <Text variant="smallMedium" color="muted">
          Bank
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={bank ? `Bank: ${bank.name}` : 'Choose bank'} onPress={() => setPicker(true)} style={[styles.select, { backgroundColor: colors.surface, borderColor: touched && errors.bank ? colors.danger : colors.line }]}>
          <Text color={bank ? 'text' : 'subtle'} style={{ flex: 1 }}>
            {bank?.name ?? 'Choose your bank'}
          </Text>
          <ChevronDown size={18} color={colors.muted} />
        </Pressable>
        {touched && errors.bank ? (
          <Text variant="small" color="danger">
            {errors.bank}
          </Text>
        ) : null}
      </View>
      <Input label="Account number" value={account} onChangeText={(t) => setAccount(t.replace(/\D/g, '').slice(0, 10))} keyboardType="number-pad" maxLength={10} placeholder="0123456789" error={touched ? errors.account : null} />
      <Text variant="small" color="muted">
        We check the account with your bank and pay only to the name it returns. It should be in your own name.
      </Text>
      {save.isError ? <Text color="danger">{save.error.message}</Text> : null}

      <Sheet visible={picker} onClose={() => setPicker(false)} title="Choose your bank">
        {banks.data?.map((b) => (
          <Pressable
            key={b.code}
            accessibilityRole="button"
            onPress={() => {
              setBank(b);
              setPicker(false);
            }}
            style={[styles.bank, { borderBottomColor: colors.line }]}>
            <Text variant="bodyMedium" color={bank?.code === b.code ? 'primary' : 'heading'}>
              {b.name}
            </Text>
          </Pressable>
        ))}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  select: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: spacing.lg, borderRadius: radius.md, borderWidth: 1 },
  bank: { paddingVertical: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth },
});
