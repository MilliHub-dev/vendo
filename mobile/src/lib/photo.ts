import { requireOptionalNativeModule } from 'expo';
import * as Location from 'expo-location';
import { Platform } from 'react-native';

/** A photo ready to send to Vendo: the bytes plus where and when it was taken (spec 9.2). */
export type CapturedPhoto = {
  base64: string;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  /** shown back to the person before it uploads */
  uri: string;
  capturedAt: string;
  inAppCapture: boolean;
  location?: { lat: number; lng: number };
};

/**
 * Opens the camera, or the gallery where gallery photos are allowed (only the buyer’s photos of a problem).
 * The camera module is loaded only when needed: app builds from before it was added don't have it, and an
 * over-the-air update must not crash them. They get a clear message instead.
 */
const UPDATE_APP = 'Update the Vendo app from the App Store or Google Play to take photos.';

/**
 * False on app builds made before the camera was added. They can still receive over-the-air updates
 * (same app version), so the camera must never be touched there: checked without loading the module.
 */
export function canTakePhotos(): boolean {
  if (Platform.OS === 'web') return true;
  try {
    return requireOptionalNativeModule('ExponentImagePicker') != null;
  } catch {
    return false;
  }
}

export async function takePhoto(source: 'camera' | 'gallery' = 'camera'): Promise<CapturedPhoto | null> {
  if (!canTakePhotos()) throw new Error(UPDATE_APP);
  let picker: typeof import('expo-image-picker');
  try {
    picker = await import('expo-image-picker');
  } catch {
    throw new Error(UPDATE_APP);
  }
  const permission = source === 'camera' ? await picker.requestCameraPermissionsAsync() : await picker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) throw new Error(source === 'camera' ? 'Vendo needs your camera for this. Allow it in your phone’s settings.' : 'Vendo needs access to your photos for this. Allow it in your phone’s settings.');
  const options = { mediaTypes: ['images' as const], quality: 0.6, base64: true, exif: false, allowsEditing: false };
  const result = source === 'camera' ? await picker.launchCameraAsync(options) : await picker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  if (!asset.base64) throw new Error('We couldn’t read that photo. Try again.');
  const mime = asset.mimeType === 'image/png' || asset.mimeType === 'image/webp' ? asset.mimeType : 'image/jpeg';
  if (asset.base64.length > 4_000_000) throw new Error('That photo is too large. Try again with less zoom or a simpler background.');
  return { base64: asset.base64, mime, uri: asset.uri, capturedAt: new Date().toISOString(), inAppCapture: source === 'camera', location: await roughLocation() };
}

/** Only if location is already allowed: a photo never waits on, or asks for, location. */
async function roughLocation(): Promise<{ lat: number; lng: number } | undefined> {
  if (Platform.OS === 'web') return undefined;
  try {
    if (!(await Location.getForegroundPermissionsAsync()).granted) return undefined;
    const last = await Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000 });
    return last ? { lat: last.coords.latitude, lng: last.coords.longitude } : undefined;
  } catch {
    return undefined;
  }
}
