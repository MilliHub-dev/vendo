import { useLocalSearchParams, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { Camera, ImagePlus } from 'lucide-react-native';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAddPhoto, useDeal, useOpenDispute, type DisputeReason } from '@/api/safepay';
import { firstName } from '@/components/safepay';
import { Button, Input, OptionRow, Screen, Text } from '@/components/ui';
import { disputeReasons } from '@/lib/safepay';
import { takePhoto } from '@/lib/photo';
import { confirm } from '@/store/confirm';
import { radius, spacing, useTheme } from '@/theme';

/** Buyer reports a problem inside the inspection window. Payment stays held until a dispute officer decides. */
export default function DisputeScreen() {
  const { ref } = useLocalSearchParams<{ ref: string }>();
  const { colors } = useTheme();
  const router = useRouter();
  const { data: deal } = useDeal(ref);
  const open = useOpenDispute();
  const [reason, setReason] = useState<DisputeReason | null>(null);
  const [details, setDetails] = useState('');
  const [touched, setTouched] = useState(false);
  const addPhoto = useAddPhoto();
  const [shots, setShots] = useState<string[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const uploaded = deal?.evidence.filter((e) => e.kind === 'buyer_unboxing' && e.mine).length ?? 0;
  const add = async (source: 'camera' | 'gallery') => {
    setPhotoError(null);
    setAdding(true);
    try {
      const shot = await takePhoto(source);
      if (!shot) return;
      await addPhoto.mutateAsync({ ref, kind: 'buyer_unboxing', photo: shot });
      setShots((s) => [...s, shot.uri]);
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : 'We couldn’t add that photo. Try again.');
    } finally {
      setAdding(false);
    }
  };

  const errors = { reason: !reason ? 'Choose what went wrong' : null, details: details.trim().length < 15 ? 'Tell us a bit more so the officer can decide fairly' : null };
  const submit = () => {
    setTouched(true);
    if (errors.reason || errors.details || !reason) return;
    confirm({
      title: 'Report this problem?',
      message: `Payment stays on hold and ${deal ? firstName(deal.counterparty.name) : 'the seller'} is told. A Vendo dispute officer reviews the photos and both sides before deciding.`,
      confirmLabel: 'Report problem',
      cancelLabel: 'Go back',
      onConfirm: () => open.mutate({ ref, reason, details: details.trim() }, { onSuccess: () => router.back() }),
    });
  };

  return (
    <Screen footer={<Button title="Report problem" loading={open.isPending} onPress={submit} />}>
      <Text color="muted">Your money stays on hold while we look into it. Nothing is released to the seller until a decision is made.</Text>

      <Text variant="heading">What went wrong?</Text>
      <View style={{ gap: spacing.sm }} accessibilityRole="radiogroup">
        {disputeReasons.map((r) => (
          <OptionRow key={r.value} title={r.label} subtitle={r.hint} selected={reason === r.value} onPress={() => setReason(r.value)} />
        ))}
      </View>
      {touched && errors.reason ? <Text color="danger">{errors.reason}</Text> : null}

      <Input label="What happened?" placeholder="Describe the problem and what you expected" value={details} onChangeText={setDetails} multiline maxLength={1000} error={touched ? errors.details : null} />

      <View style={[styles.photos, { borderColor: colors.line, backgroundColor: colors.surface }]}>
        <View style={styles.photoHead}>
          <ImagePlus size={22} color={colors.subtle} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium">Add photos {uploaded ? `(${uploaded} of 6)` : ''}</Text>
            <Text variant="small" color="muted">
              Show the item and the package as you opened it. They go to the dispute officer, and the seller sees them too.
            </Text>
          </View>
        </View>
        {shots.length ? (
          <View style={styles.thumbs}>
            {shots.map((uri) => (
              <Image key={uri} source={{ uri }} style={[styles.thumb, { backgroundColor: colors.surfaceAlt }]} contentFit="cover" accessibilityLabel="Photo you added" />
            ))}
          </View>
        ) : null}
        {uploaded < 6 ? (
          <View style={styles.thumbs}>
            <Button title="Camera" variant="secondary" icon={<Camera size={16} color={colors.heading} />} loading={adding} onPress={() => void add('camera')} style={{ flex: 1 }} />
            <Button title="From gallery" variant="secondary" icon={<ImagePlus size={16} color={colors.heading} />} disabled={adding} onPress={() => void add('gallery')} style={{ flex: 1 }} />
          </View>
        ) : null}
        {photoError ? <Text color="danger">{photoError}</Text> : null}
      </View>

      {open.isError ? <Text color="danger">{open.error.message}</Text> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  photos: { gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg, borderWidth: 1.5, borderStyle: 'dashed' },
  photoHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  thumb: { width: 72, height: 72, borderRadius: radius.md },
});
