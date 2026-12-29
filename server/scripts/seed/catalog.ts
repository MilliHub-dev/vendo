/**
 * Sample stores for `npm run db:seed`. Photos are cut-outs in ./images/<key>.webp
 * (made from generated photo sheets with ./cut-sheets.ts).
 * Prices are in naira. Option groups become "Sides / Drinks / Sauces" tabs on the plate; a
 * required pick-one group (min 1, max 1) becomes the size picker.
 */
type Choice = [name: string, naira: number, image?: string];
export type Group = { name: string; min: number; max: number; choices: Choice[] };
export type Product = { name: string; description: string; naira: number; section: string; image: string; groups?: Group[] };
export type SeedVendor = { key: string; name: string; category: 'restaurant' | 'fast_food' | 'drinks' | 'groceries' | 'pharmacy'; cuisine: string; description: string; cover: string; prepMinutes: number; rating: number; menu: string[] };
export type City = { south: number; north: number; west: number; east: number; streets: string[] };

export const cities: Record<string, City> = {
  Abuja: { south: 9.02, north: 9.09, west: 7.44, east: 7.52, streets: ['Ahmadu Bello Way', 'Herbert Macaulay Way', 'Aminu Kano Crescent', 'Adetokunbo Ademola Crescent', 'Tafawa Balewa Way'] },
  Kaduna: { south: 10.49, north: 10.55, west: 7.41, east: 7.46, streets: ['Ahmadu Bello Way', 'Independence Way', 'Constitution Road', 'Ali Akilu Road', 'Kawo Road'] },
  Kano: { south: 11.97, north: 12.03, west: 8.49, east: 8.55, streets: ['Zoo Road', 'Murtala Mohammed Way', 'Bompai Road', 'Club Road', 'Ibrahim Taiwo Road'] },
  Lagos: { south: 6.58, north: 6.62, west: 3.33, east: 3.37, streets: ['Allen Avenue', 'Obafemi Awolowo Way', 'Opebi Road', 'Toyin Street', 'Adeniyi Jones Avenue'] },
};

const sides: Group = { name: 'Sides', min: 0, max: 4, choices: [['Fried plantain', 800, 'plantain'], ['Jollof rice', 1500, 'jollof'], ['Chips', 1200, 'chips'], ['Coleslaw', 700, 'coleslaw'], ['Moi moi', 900, 'moimoi']] };
const drinks: Group = { name: 'Drinks', min: 0, max: 3, choices: [['Cola', 500, 'cola'], ['Malt', 600, 'malt'], ['Chapman', 1500, 'chapman'], ['Water', 300, 'water']] };
const sauces: Group = { name: 'Sauces', min: 0, max: 3, choices: [['Pepper sauce', 200, 'pepper_sauce'], ['Garlic mayo', 300, 'garlic_mayo'], ['Suya spice', 200, 'suya_spice'], ['Ketchup', 150, 'ketchup']] };
const protein: Group = { name: 'Protein', min: 1, max: 2, choices: [['Chicken', 1500, 'chicken_piece'], ['Beef', 1200, 'beef'], ['Fish', 1800, 'fish']] };
const homeSides: Group = { name: 'Sides', min: 0, max: 3, choices: [['Fried plantain', 800, 'plantain'], ['Moi moi', 900, 'moimoi'], ['Coleslaw', 700, 'coleslaw']] };
const cupSize: Group = { name: 'Size', min: 1, max: 1, choices: [['Regular', 0], ['Large', 700]] };
const snack: Group = { name: 'Add a snack', min: 0, max: 2, choices: [['Fried plantain', 1000, 'plantain'], ['Moi moi', 900, 'moimoi'], ['Chicken', 1500, 'chicken_piece']] };

export const products: Record<string, Product> = {
  // Grill Republic
  whole_chicken: { name: 'Charcoal chicken', description: 'Flame-grilled over charcoal, glazed in our house pepper rub.', naira: 4500, section: 'Grill', image: 'whole_chicken', groups: [{ name: 'Portion', min: 1, max: 1, choices: [['Quarter', 0], ['Half', 4000], ['Whole', 10500]] }, sides, drinks, sauces] },
  chicken_burger: { name: 'Crispy chicken burger', description: 'Buttermilk fried chicken, lettuce, tomato and mayo in a toasted bun.', naira: 4200, section: 'Burgers', image: 'chicken_burger', groups: [sides, drinks, sauces] },
  suya_wrap: { name: 'Beef suya wrap', description: 'Spicy suya beef, onions and tomato in a warm flatbread.', naira: 3800, section: 'Wraps', image: 'suya_wrap', groups: [drinks, sauces] },
  shawarma: { name: 'Chicken shawarma', description: 'Grilled chicken, cabbage, cream and hot sauce, wrapped tight.', naira: 3500, section: 'Wraps', image: 'shawarma', groups: [drinks, sauces] },
  chips: { name: 'Chips', description: 'Crispy golden fries.', naira: 1500, section: 'Sides', image: 'chips' },
  plantain: { name: 'Fried plantain', description: 'Sweet ripe dodo.', naira: 1200, section: 'Sides', image: 'plantain' },
  // Mama Put Kitchen
  jollof: { name: 'Party jollof rice', description: 'Smoky, firewood-style jollof. Choose your protein.', naira: 2500, section: 'Rice', image: 'jollof', groups: [protein, homeSides, drinks] },
  fried_rice: { name: 'Fried rice', description: 'Nigerian fried rice with mixed vegetables.', naira: 2500, section: 'Rice', image: 'fried_rice', groups: [protein, homeSides, drinks] },
  pounded_yam_egusi: { name: 'Pounded yam & egusi', description: 'Soft pounded yam with rich egusi soup.', naira: 4000, section: 'Swallow', image: 'pounded_yam_egusi', groups: [protein, drinks] },
  amala_ewedu: { name: 'Amala & ewedu', description: 'Amala with ewedu and buka stew.', naira: 3500, section: 'Swallow', image: 'amala_ewedu', groups: [protein, drinks] },
  moimoi: { name: 'Moi moi', description: 'Steamed bean pudding.', naira: 900, section: 'Sides', image: 'moimoi' },
  // Zobo & Juice Bar
  zobo: { name: 'Zobo', description: 'Chilled hibiscus with ginger and pineapple.', naira: 1200, section: 'Local drinks', image: 'zobo', groups: [cupSize, snack] },
  kunu: { name: 'Kunu aya', description: 'Creamy tiger nut drink.', naira: 1000, section: 'Local drinks', image: 'kunu', groups: [cupSize, snack] },
  chapman: { name: 'Chapman', description: 'The classic Nigerian mocktail.', naira: 2000, section: 'Mocktails', image: 'chapman', groups: [cupSize, snack] },
  orange_juice: { name: 'Fresh orange juice', description: 'Squeezed to order.', naira: 2200, section: 'Juices', image: 'orange_juice', groups: [cupSize, snack] },
  smoothie: { name: 'Berry smoothie', description: 'Mixed berries, banana and yoghurt.', naira: 3000, section: 'Smoothies', image: 'smoothie', groups: [cupSize, snack] },
  water_bar: { name: 'Bottled water', description: '75cl.', naira: 300, section: 'Water', image: 'water' },
  // FreshMart Supermarket
  rice_bag: { name: 'Parboiled rice, 5kg', description: 'Long grain, stone-free.', naira: 9500, section: 'Rice & grains', image: 'rice_bag' },
  noodles: { name: 'Instant noodles, 3 pack', description: 'Chicken flavour.', naira: 1200, section: 'Pantry', image: 'noodles' },
  eggs: { name: 'Eggs, crate of 30', description: 'Fresh farm eggs.', naira: 5800, section: 'Fresh', image: 'eggs' },
  bread: { name: 'Sliced bread', description: 'Soft white loaf.', naira: 1500, section: 'Bakery', image: 'bread' },
  tomatoes: { name: 'Fresh tomatoes, 1kg', description: 'Ripe and firm.', naira: 2000, section: 'Fresh', image: 'tomatoes' },
  veg_oil: { name: 'Vegetable oil, 1L', description: 'Pure cooking oil.', naira: 3200, section: 'Pantry', image: 'veg_oil' },
  milk_tin: { name: 'Evaporated milk', description: '160g tin.', naira: 900, section: 'Pantry', image: 'milk_tin' },
  sugar: { name: 'Cube sugar', description: '500g box.', naira: 1100, section: 'Pantry', image: 'sugar' },
  water_mart: { name: 'Bottled water', description: '75cl.', naira: 300, section: 'Drinks', image: 'water' },
  cola_mart: { name: 'Cola, can', description: '33cl can.', naira: 500, section: 'Drinks', image: 'cola' },
  // CarePlus Pharmacy
  paracetamol: { name: 'Paracetamol 500mg', description: 'Pack of 12 tablets. For pain and fever.', naira: 800, section: 'Pain relief', image: 'paracetamol' },
  vitamin_c: { name: 'Vitamin C 1000mg', description: '30 chewable tablets.', naira: 2500, section: 'Vitamins', image: 'vitamin_c' },
  sanitiser: { name: 'Hand sanitiser, 250ml', description: '70% alcohol gel.', naira: 1800, section: 'Hygiene', image: 'sanitiser' },
  ors: { name: 'ORS sachets, 3 pack', description: 'Oral rehydration salts.', naira: 600, section: 'First aid', image: 'ors' },
  plasters: { name: 'Plasters', description: 'Box of 20 assorted.', naira: 1200, section: 'First aid', image: 'plasters' },
  masks: { name: 'Face masks, 10 pack', description: '3-ply disposable.', naira: 1500, section: 'Hygiene', image: 'masks' },
  cough_syrup: { name: 'Cough syrup, 100ml', description: 'For dry and chesty cough.', naira: 2200, section: 'Cold & flu', image: 'cough_syrup' },
  thermometer: { name: 'Digital thermometer', description: 'Reads in 60 seconds.', naira: 4500, section: 'Devices', image: 'thermometer' },
};

export const vendors: SeedVendor[] = [
  { key: 'grill-republic', name: 'Grill Republic', category: 'fast_food', cuisine: 'Grills · Burgers · Wraps', description: 'Charcoal chicken, burgers and wraps.', cover: 'whole_chicken', prepMinutes: 25, rating: 4.7, menu: ['whole_chicken', 'chicken_burger', 'suya_wrap', 'shawarma', 'chips', 'plantain'] },
  { key: 'mama-put', name: 'Mama Put Kitchen', category: 'restaurant', cuisine: 'Nigerian home cooking', description: 'Jollof, swallow and soups like home.', cover: 'jollof', prepMinutes: 20, rating: 4.6, menu: ['jollof', 'fried_rice', 'pounded_yam_egusi', 'amala_ewedu', 'moimoi', 'plantain'] },
  { key: 'zobo-juice-bar', name: 'Zobo & Juice Bar', category: 'drinks', cuisine: 'Zobo · Juices · Smoothies', description: 'Fresh local drinks, juices and smoothies.', cover: 'zobo', prepMinutes: 10, rating: 4.8, menu: ['zobo', 'kunu', 'chapman', 'orange_juice', 'smoothie', 'water_bar'] },
  { key: 'freshmart', name: 'FreshMart Supermarket', category: 'groceries', cuisine: 'Groceries & provisions', description: 'Everyday groceries delivered.', cover: 'rice_bag', prepMinutes: 15, rating: 4.5, menu: ['rice_bag', 'noodles', 'eggs', 'bread', 'tomatoes', 'veg_oil', 'milk_tin', 'sugar', 'water_mart', 'cola_mart'] },
  { key: 'careplus', name: 'CarePlus Pharmacy', category: 'pharmacy', cuisine: 'Pharmacy & health', description: 'Over-the-counter medicine and health essentials.', cover: 'paracetamol', prepMinutes: 10, rating: 4.7, menu: ['paracetamol', 'vitamin_c', 'sanitiser', 'ors', 'plasters', 'masks', 'cough_syrup', 'thermometer'] },
];
