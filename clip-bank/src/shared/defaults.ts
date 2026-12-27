import type { Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  max_jobs: 2, durations: [2, 3, 4], max_clips: 40, sensitivity: 5, ocr: true, vision: false, min_free_gb: 5,
};

/** Keywords are matched as whole words against titles, captions, file names and on-screen text. */
export const DEFAULT_BRANDS = [
  { name: 'Walmart', folder: 'Walmart', keywords: ['walmart', 'great value', 'walmart supercenter'] },
  { name: 'Target', folder: 'Target', keywords: ['target', 'good & gather', 'bullseyes playground', 'target run'] },
  { name: 'Costco', folder: 'Costco', keywords: ['costco', 'kirkland', 'kirkland signature', 'costco wholesale'] },
  { name: "Sam's Club", folder: 'Sams_Club', keywords: ["sam's club", 'sams club', 'samsclub', "member's mark", 'members mark'] },
  { name: 'Starbucks', folder: 'Starbucks', keywords: ['starbucks', 'frappuccino'] },
  { name: 'Sephora', folder: 'Sephora', keywords: ['sephora'] },
  { name: 'Best Buy', folder: 'Best_Buy', keywords: ['best buy', 'bestbuy', 'geek squad'] },
  { name: 'Neiman Marcus', folder: 'Neiman_Marcus', keywords: ['neiman marcus', 'neimanmarcus'] },
];

/**
 * folder  – subfolder used when the clip has a brand
 * loose   – top-level folder under Clips/ used when it has none
 * prompt  – caption compared against the frame by the optional vision model
 */
export const DEFAULT_CATEGORIES = [
  { name: 'Shopping trips', folder: 'Shopping', loose: 'Shopping', keywords: ['shopping trip', 'shop with me', 'shopping vlog', 'target run', 'shopping'], prompt: 'people shopping inside a retail store', query: 'shopping vlog' },
  { name: 'Store entrances', folder: 'Store_Visits', loose: 'Store_Visits', keywords: ['store entrance', 'entrance', 'storefront', 'walking in'], prompt: 'the outside entrance of a large retail store', query: 'store entrance' },
  { name: 'Walking through aisles', folder: 'Store_Visits', loose: 'Store_Visits', keywords: ['aisle', 'aisles', 'store walk', 'walk through', 'walkthrough', 'store tour'], prompt: 'a store aisle with shelves on both sides', query: 'store walk through' },
  { name: 'Product displays', folder: 'Product_Displays', loose: 'Product_Displays', keywords: ['display', 'shelf', 'shelves', 'new arrivals', 'new finds', 'finds'], prompt: 'products displayed on a store shelf', query: 'new finds' },
  { name: 'Shopping carts', folder: 'Shopping', loose: 'Shopping', keywords: ['shopping cart', 'cart', 'basket', 'trolley'], prompt: 'a shopping cart filled with products', query: 'shopping cart POV' },
  { name: 'Checkout', folder: 'Checkout', loose: 'Checkout', keywords: ['checkout', 'check out', 'self checkout', 'cashier', 'register', 'receipt'], prompt: 'a store checkout counter with a cash register', query: 'checkout vlog' },
  { name: 'Grocery shopping', folder: 'Shopping', loose: 'Grocery_Shopping', keywords: ['grocery', 'groceries', 'weekly groceries', 'produce'], prompt: 'groceries and fresh food in a supermarket', query: 'weekly groceries' },
  { name: 'Bulk shopping hauls', folder: 'Hauls', loose: 'Grocery_Shopping', keywords: ['haul', 'bulk', 'bulk haul', 'restock', 'grocery haul'], prompt: 'a large haul of bulk groceries spread on a table', query: 'bulk haul' },
  { name: 'Product unboxing', folder: 'Unboxing', loose: 'Product_Unboxing', keywords: ['unboxing', 'unbox', 'opening'], prompt: 'hands opening a cardboard box to unbox a product', query: 'product unboxing' },
  { name: 'Household activities', folder: 'Lifestyle', loose: 'Lifestyle', keywords: ['cleaning', 'cooking', 'laundry', 'organizing', 'kitchen', 'meal prep'], prompt: 'a person doing household chores at home', query: 'home restock' },
  { name: 'Product demonstrations', folder: 'Products', loose: 'Product_Displays', keywords: ['demo', 'review', 'how to use', 'testing', 'tutorial'], prompt: 'hands demonstrating how a product is used', query: 'product review' },
  { name: 'Daily vlogs', folder: 'Daily_Vlogs', loose: 'Daily_Vlogs', keywords: ['daily vlog', 'day in my life', 'day in the life', 'vlog', 'ditl'], prompt: 'a person filming a vlog of their day', query: 'day in my life' },
  { name: 'Lifestyle footage', folder: 'Lifestyle', loose: 'Lifestyle', keywords: ['lifestyle', 'morning routine', 'routine', 'family'], prompt: 'everyday family life at home', query: 'lifestyle vlog' },
  { name: 'Reactions', folder: 'Reactions', loose: 'Reactions', keywords: ['reaction', 'reacting', 'surprise', 'shocked'], prompt: 'a close-up of a person reacting with surprise', query: 'reaction' },
];

/** Vision-only object tags (not categories). */
export const OBJECT_PROMPTS: Record<string, string> = {
  'shopping cart': 'a shopping cart', basket: 'a shopping basket carried by hand', 'store aisle': 'a store aisle',
  checkout: 'a store checkout', people: 'several people in a store', packaging: 'packaged products with labels',
  'cardboard box': 'an open cardboard box', food: 'food on a table', 'parking lot': 'a store parking lot',
  receipt: 'a paper receipt', 'home interior': 'the interior of a home', selfie: 'a person talking to the camera',
};

/** Brand-specific subfolder names requested in the folder spec. */
export const FOLDER_OVERRIDES: Record<string, Record<string, string>> = {
  Target: { Product_Displays: 'Products' },
};

export const FOLDER_TREE: Record<string, string[]> = {
  Walmart: ['Shopping', 'Store_Visits', 'Product_Displays', 'Checkout', 'Hauls'],
  Target: ['Shopping', 'Store_Visits', 'Products', 'Unboxing'],
  Costco: [], Sams_Club: [], Grocery_Shopping: [], Product_Unboxing: [], Lifestyle: [], Daily_Vlogs: [], Reactions: [],
};

export function buildQueries(brand: string | null, categories: { name: string }[]): string[] {
  const out = new Set<string>();
  const b = brand ? brand + ' ' : '';
  for (const c of categories) {
    const d = DEFAULT_CATEGORIES.find((x) => x.name === c.name);
    out.add((b + (d?.query ?? c.name.toLowerCase())).trim());
    if (c.name === 'Grocery shopping') out.add((b + 'grocery haul').trim());
    if (c.name === 'Bulk shopping hauls' && brand) out.add(b + 'haul');
    if (c.name === 'Shopping trips' && brand) out.add(b + 'shop with me');
  }
  if (!categories.length && brand) ['shopping vlog', 'haul', 'shop with me'].forEach((s) => out.add(b + s));
  return [...out];
}

const SLOT_LIBRARY: { when: RegExp; label: string; terms: string }[] = [
  { when: /bulk|haul|grocer|restock/i, label: 'Bulk groceries', terms: 'bulk, haul, groceries, grocery' },
  { when: /christmas|holiday|thanksgiving|hosting|party/i, label: 'Holiday food', terms: 'holiday, christmas, thanksgiving, food, dessert, hosting' },
  { when: /unbox/i, label: 'Unboxing', terms: 'unboxing, cardboard box, opening' },
  { when: /beauty|makeup|skincare|sephora/i, label: 'Beauty products', terms: 'makeup, skincare, beauty, sephora' },
  { when: /tech|electronic|gaming|best buy/i, label: 'Electronics', terms: 'electronics, tv, laptop, gaming' },
  { when: /coffee|starbucks|drink/i, label: 'Drinks', terms: 'coffee, drink, starbucks, frappuccino' },
  { when: /reaction|surprise|gift/i, label: 'Reaction', terms: 'reaction, surprise' },
  { when: /home|clean|kitchen|family/i, label: 'At home', terms: 'home interior, kitchen, cleaning, lifestyle' },
];

export function buildSlots(angle: string): { label: string; terms: string }[] {
  const mid = SLOT_LIBRARY.filter((s) => s.when.test(angle)).map(({ label, terms }) => ({ label, terms }));
  return [
    { label: 'Store entrance', terms: 'store entrance, entrance, storefront, parking lot' },
    { label: 'Shopping cart', terms: 'shopping cart, cart, basket' },
    ...(mid.length ? mid : [{ label: 'Walking the aisles', terms: 'aisle, store aisle, store walk' }]),
    { label: 'Product close-ups', terms: 'product display, packaging, shelf, products, product demonstrations' },
    { label: 'Checkout', terms: 'checkout, cashier, register, receipt' },
  ];
}
