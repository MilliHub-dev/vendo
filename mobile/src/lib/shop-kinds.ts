import type { ImageSourcePropType } from 'react-native';

import type { VendorCategory } from '@/api/types';

/** The four doors on Home. Food covers restaurants and fast food. */
export type ShopKind = 'food' | 'drinks' | 'groceries' | 'pharmacy';

type Kind = {
  label: string;
  blurb: string;
  emoji: string;
  /** a cut-out photo shown on a plate, in place of the emoji */
  image?: ImageSourcePropType;
  categories: VendorCategory[];
  tint: string;
  tintDark: string;
  /** the stronger colour of the backdrop's gradient and shapes */
  accent: string;
  accentDark: string;
};

export const shopKinds: Record<ShopKind, Kind> = {
  food: { label: 'Food', blurb: 'Restaurants & fast food', emoji: '🍛', image: require('../../assets/images/kind-food.webp'), categories: ['restaurant', 'fast_food'], tint: '#FFF1E6', tintDark: '#3A2618', accent: '#FF8A3D', accentDark: '#C2571B' },
  drinks: { label: 'Drinks', blurb: 'Juice, zobo & more', emoji: '🥤', image: require('../../assets/images/kind-drinks.webp'), categories: ['drinks'], tint: '#FDEBEF', tintDark: '#3A1D24', accent: '#F0506E', accentDark: '#B3304B' },
  groceries: { label: 'Groceries', blurb: 'Supermarkets & provisions', emoji: '🛒', image: require('../../assets/images/kind-groceries.webp'), categories: ['groceries'], tint: '#E9F7EE', tintDark: '#173326', accent: '#2FB36B', accentDark: '#1E7A48' },
  pharmacy: { label: 'Pharmacy', blurb: 'Medicine & health', emoji: '💊', image: require('../../assets/images/kind-pharmacy.webp'), categories: ['pharmacy'], tint: '#E8F0FF', tintDark: '#16264A', accent: '#3D7BFF', accentDark: '#2453B8' },
};

export const shopKindOrder: ShopKind[] = ['food', 'drinks', 'groceries', 'pharmacy'];

export const isShopKind = (value: unknown): value is ShopKind => typeof value === 'string' && value in shopKinds;

/** Groceries and pharmacies fill a trolley; food and drinks are built on a plate. */
export const fillsTrolley = (category: VendorCategory) => category === 'groceries' || category === 'pharmacy';
