import * as ImagePicker from 'expo-image-picker';

import type { JobPhoto } from '@/api/types';

const MAX_BYTES = 3 * 1024 * 1024; // the server's limit for Vendo Pay photos

/**
 * Vendo Pay proof photos come straight from the camera (the server refuses gallery photos and anything older than
 * 15 minutes). Resolves to null if the rider backs out.
 */
export async function takeJobPhoto(): Promise<JobPhoto | null> {
  const { granted } = await ImagePicker.requestCameraPermissionsAsync();
  if (!granted) throw new Error('Allow camera access in your phone’s settings to take delivery photos.');
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6, base64: true, allowsEditing: false, exif: false });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset?.base64) return null;
  if (asset.base64.length * 0.75 > MAX_BYTES) throw new Error('That photo is too large. Take it again.');
  return { base64: asset.base64, mime: asset.mimeType === 'image/png' ? 'image/png' : 'image/jpeg', capturedAt: new Date().toISOString() };
}
