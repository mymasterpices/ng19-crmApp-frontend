import { computed, inject, Injectable, signal } from '@angular/core';
import { finalize, Subject, tap } from 'rxjs';

import { environment } from '../../../environments/environment';
import { AuthService } from '../auth.service';
import { CustomerCartService } from '../customercart/customerCart.service';

export interface CatalogueFilters {
  category: string | null;
  sub: string | null;
  karats: number[];
  metals: string[];
  wtMin: number | null;
  wtMax: number | null;
  diaMin: number | null;
  diaMax: number | null;
  stoneMin: number | null;
  stoneMax: number | null;
  priceMin: number | null;
  priceMax: number | null;
}

export const noFilters = (): CatalogueFilters => ({
  category: null,
  sub: null,
  karats: [],
  metals: [],
  wtMin: null,
  wtMax: null,
  diaMin: null,
  diaMax: null,
  stoneMin: null,
  stoneMax: null,
  priceMin: null,
  priceMax: null,
});

const SAVED_ITEMS_KEY = 'savedItems'; // same key as Product Search and Cart
const MAX_ITEMS = 50; // same limit as the server
const GST_PERCENT = 3;

export const titleCase = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Shared by the catalogue list and the product details page:
 * the customer's selection, the price maths, and the place in the list
 * (filters, page, scroll), so going back shows the same products.
 */
@Injectable({ providedIn: 'root' })
export class CatalogueService {
  private auth = inject(AuthService);
  private customerCart = inject(CustomerCartService);

  // ---------- Place in the list ----------
  filters = signal<CatalogueFilters>(noFilters());
  sort = signal('best');
  page = signal(1);
  products = signal<any[]>([]);
  total = signal(0);
  subCategories = signal<string[] | null>(null); // of the chosen category
  scrollY = 0;
  private owner = '';

  // ---------- Selection ----------
  selected = signal<any[]>([]);
  private readonly codes = computed(
    () => new Set(this.selected().map((i) => i.jewel_code)),
  );
  readonly selectedTotal = computed(() =>
    this.selected().reduce((sum, i) => sum + this.priceOf(i), 0),
  );
  sending = signal(false);
  readonly limitReached = new Subject<number>(); // the header shows the message
  private sentItems = signal<any[] | null>(null);
  readonly selectionSent = computed(() => this.sentItems() === this.selected());

  /** Called when a catalogue page opens */
  start() {
    const user = this.auth.getUserId();
    if (user !== this.owner) {
      // another login on the same device starts clean
      this.owner = user;
      this.filters.set(noFilters());
      this.sort.set('best');
      this.page.set(1);
      this.products.set([]);
      this.total.set(0);
      this.subCategories.set(null);
      this.scrollY = 0;
      this.sentItems.set(null);
    }
    const saved = this.readSelection();
    if (JSON.stringify(saved) !== JSON.stringify(this.selected())) {
      this.selected.set(saved);
    }
  }

  isSelected(code: string) {
    return this.codes().has(code);
  }

  toggleSelect(item: any) {
    const now = this.selected();
    if (this.isSelected(item.jewel_code)) {
      this.saveSelection(now.filter((i) => i.jewel_code !== item.jewel_code));
    } else if (now.length >= MAX_ITEMS) {
      this.limitReached.next(MAX_ITEMS);
    } else {
      this.saveSelection([
        ...now,
        { ...item, final_price: this.breakup(item).total },
      ]);
    }
  }

  private saveSelection(items: any[]) {
    this.selected.set(items);
    this.customerCart.sync(items);
    try {
      localStorage.setItem(SAVED_ITEMS_KEY, JSON.stringify(items));
    } catch {
      /* storage full or blocked: the selection is still saved on the server */
    }
  }

  private readSelection(): any[] {
    try {
      const items = JSON.parse(localStorage.getItem(SAVED_ITEMS_KEY) ?? '[]');
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  }

  /** Same as "Mark Selection" in the cart: saves it and alerts the store */
  sendSelection() {
    const items = this.selected();
    this.sending.set(true);
    return this.customerCart.send(items).pipe(
      tap(() => this.sentItems.set(items)),
      finalize(() => this.sending.set(false)),
    );
  }

  // ---------- Product text and price ----------
  name(p: any): string {
    return titleCase(p.product_category || p.sub_category);
  }

  karat(p: any): string {
    return p.material ? `${p.material}K` : '';
  }

  /** e.g. "18K White · 59.976 g" */
  spec(p: any): string {
    return [
      [this.karat(p), titleCase(p.metal)].filter(Boolean).join(' '),
      p.net_wt ? `${p.net_wt} g` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  isSold(p: any): boolean {
    return p.item_status === 'Sold';
  }

  imageUrl(p: any): string {
    return (
      p.product_image_url ||
      `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(p.jewel_code)}.jpg`
    );
  }
  rupees(n: number): string {
    return '₹' + Math.round(n || 0).toLocaleString('en-IN');
  }

  /** Selected pieces keep the price they were selected at */
  priceOf(p: any): number {
    return p.final_price ?? this.breakup(p).total;
  }

  /** Every part of the price, no discount (same maths as Product Search) */
  breakup(p: any) {
    const metal = p.metal_amt || 0;
    const diamonds = this.sum(p.diamonds, 'diamond_amount');
    const stones = this.sum(p.stones, 'stone_sale_amount');
    const material = metal + diamonds + stones;
    const making = p.making_charge
      ? (material * p.making_charge) / 100
      : p.making_amt || 0;
    const subtotal = material + making;
    const gst = (subtotal * GST_PERCENT) / 100;
    return {
      metal,
      making,
      diamonds,
      diamondWt: this.sum(p.diamonds, 'diamond_weight'),
      diamondPcs: this.sum(p.diamonds, 'diamond_pieces'),
      stones,
      stoneWt: this.sum(p.stones, 'stone_weight'),
      stonePcs: this.sum(p.stones, 'stone_pieces'),
      subtotal,
      gst,
      total: round2(subtotal + gst),
    };
  }

  private sum(rows: any[] | undefined, key: string): number {
    return (rows ?? []).reduce((t, r) => t + (+r[key] || 0), 0);
  }
}
