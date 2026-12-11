import { atom, computed } from 'nanostores';

export interface CartItem {
  id: string;
  name: string;
  price: number;
  currency: string;
  image: string;
  quantity: number;
  stock?: number;
  size?: string;
  color?: string;
}

const loadInitialCart = (): CartItem[] => {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('muse_cart');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error('Failed to load cart from storage', e);
    }
  }
  return [];
};

export const cartItems = atom<CartItem[]>(loadInitialCart());
export const isCartOpen = atom<boolean>(false);

if (typeof window !== 'undefined') {
  cartItems.subscribe((items) => {
    try {
      localStorage.setItem('muse_cart', JSON.stringify(items));
    } catch (e) {
    }
  });
}

function sumProductQty(
  items: CartItem[],
  id: string,
  exclude?: { size?: string; color?: string }
): number {
  return items.reduce((sum, item) => {
    if (item.id !== id) return sum;
    if (exclude && item.size === exclude.size && item.color === exclude.color) {
      return sum;
    }
    return sum + item.quantity;
  }, 0);
}

function resolveEffectiveStock(items: CartItem[], id: string, explicitStock?: number): number | undefined {
  if (typeof explicitStock === 'number' && Number.isFinite(explicitStock)) {
    return Math.max(0, explicitStock);
  }
  const found = items.find((i) => i.id === id && typeof i.stock === 'number');
  return typeof found?.stock === 'number' && Number.isFinite(found.stock)
    ? Math.max(0, found.stock)
    : undefined;
}

export function getMaxQuantityForItem(
  items: CartItem[],
  item: Pick<CartItem, 'id' | 'size' | 'color' | 'stock'>
): number | undefined {
  const effectiveStock = resolveEffectiveStock(items, item.id, item.stock);
  if (effectiveStock === undefined) return undefined;
  const otherQty = sumProductQty(items, item.id, { size: item.size, color: item.color });
  return Math.max(0, effectiveStock - otherQty);
}

export function openCart() {
  isCartOpen.set(true);
}

export function closeCart() {
  isCartOpen.set(false);
}

export function toggleCart() {
  isCartOpen.set(!isCartOpen.get());
}

export function addToCart(
  item: Omit<CartItem, 'quantity'> & { quantity?: number }
): { added: boolean; maxReached: boolean } {
  const current = cartItems.get();
  const qtyToAdd = Math.max(1, item.quantity || 1);
  const existingIndex = current.findIndex(
    (i) => i.id === item.id && i.size === item.size && i.color === item.color
  );
  const effectiveStock = resolveEffectiveStock(current, item.id, item.stock);
  const maxForVariant =
    effectiveStock !== undefined
      ? Math.max(0, effectiveStock - sumProductQty(current, item.id, { size: item.size, color: item.color }))
      : undefined;

  if (existingIndex > -1) {
    const existing = current[existingIndex];
    const desired = existing.quantity + qtyToAdd;
    const nextQty = maxForVariant !== undefined ? Math.min(maxForVariant, desired) : desired;
    const updated = [...current];
    updated[existingIndex] = {
      ...existing,
      ...(effectiveStock !== undefined ? { stock: effectiveStock } : {}),
      quantity: Math.max(existing.quantity, nextQty),
    };
    cartItems.set(updated);
    isCartOpen.set(true);
    return {
      added: nextQty > existing.quantity,
      maxReached: maxForVariant !== undefined && nextQty >= maxForVariant,
    };
  }

  if (maxForVariant !== undefined && maxForVariant <= 0) {
    isCartOpen.set(true);
    return { added: false, maxReached: true };
  }

  const initialQty = maxForVariant !== undefined ? Math.min(maxForVariant, qtyToAdd) : qtyToAdd;
  cartItems.set([
    ...current,
    {
      ...item,
      ...(effectiveStock !== undefined ? { stock: effectiveStock } : {}),
      quantity: initialQty,
    },
  ]);
  isCartOpen.set(true);
  return {
    added: true,
    maxReached: maxForVariant !== undefined && initialQty >= maxForVariant,
  };
}

export function removeFromCart(id: string, size?: string, color?: string) {
  const current = cartItems.get();
  cartItems.set(
    current.filter(
      (item) => !(item.id === id && item.size === size && item.color === color)
    )
  );
}

export function updateQuantity(id: string, quantity: number, size?: string, color?: string) {
  if (quantity <= 0) {
    removeFromCart(id, size, color);
    return;
  }
  const current = cartItems.get();
  cartItems.set(
    current.map((item) => {
      if (item.id === id && item.size === size && item.color === color) {
        const maxForVariant = getMaxQuantityForItem(current, item);
        if (maxForVariant !== undefined) {
          if (quantity > item.quantity && item.quantity >= maxForVariant) {
            return item;
          }
          return { ...item, quantity: maxForVariant > 0 ? Math.min(quantity, maxForVariant) : item.quantity };
        }
        return { ...item, quantity };
      }
      return item;
    })
  );
}

export function syncCartStock(stockById: Record<string, number>) {
  const current = cartItems.get();
  if (current.length === 0) return;

  const remainingById = new Map<string, number>();
  let changed = false;

  const next = current.map((item) => {
    const liveStock = stockById[item.id];
    if (typeof liveStock !== 'number' || !Number.isFinite(liveStock)) {
      return item;
    }
    const normalizedStock = Math.max(0, liveStock);
    if (!remainingById.has(item.id)) {
      remainingById.set(item.id, normalizedStock);
    }
    const left = remainingById.get(item.id)!;
    const nextQty = normalizedStock > 0 ? Math.min(item.quantity, Math.max(1, left)) : item.quantity;
    remainingById.set(item.id, Math.max(0, left - nextQty));

    if (item.stock !== normalizedStock || item.quantity !== nextQty) {
      changed = true;
      return { ...item, stock: normalizedStock, quantity: nextQty };
    }
    return item;
  });

  if (changed) {
    cartItems.set(next);
  }
}

export function clearCart() {
  cartItems.set([]);
}

export const totalCartCount = computed(cartItems, (items) =>
  items.reduce((sum, item) => sum + item.quantity, 0)
);

export const cartSubtotal = computed(cartItems, (items) =>
  items.reduce((sum, item) => sum + item.price * item.quantity, 0)
);
