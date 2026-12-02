import {
  Component,
  computed,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { DecimalPipe, TitleCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { InputText } from 'primeng/inputtext';
import { Card } from 'primeng/card';
import { ButtonModule } from 'primeng/button';
import { Drawer } from 'primeng/drawer';
import { TooltipModule } from 'primeng/tooltip';
import { FloatLabel } from 'primeng/floatlabel';
import { Message } from 'primeng/message';
import { MessageService } from 'primeng/api';

import { ApiService } from '../../../services/api.service';
import { SaveitemsService } from '../../../services/saveitems.service';
import { environment } from '../../../../environments/environment';

// ─────────────────────────────────────────────
// Types & constants
// ─────────────────────────────────────────────
const GST_RATE = 0.03;

/**
 * localStorage key of the saved (favourite) list.
 * IMPORTANT: this must be the same key your SaveitemsService uses.
 * If the list already has items, the component detects the key by itself;
 * this value is only the fallback (e.g. when the list is still empty).
 */
const SAVED_ITEMS_KEY = 'savedItems';

type MakingType = 'percent' | 'fixed' | 'none';

/** Normalised diamond row (mapped from the ERP response) */
interface DiamondRow {
  weight: number;
  pieces: number;
  sizeShape: string;
  rate: number;
  quality: string;
  amount: number;
}

/** Normalised colour-stone row */
interface StoneRow {
  weight: number;
  pcs: number;
  type: string;
  rate: number;
  amount: number;
}

interface PriceBreakup {
  metal: number;
  diamonds: number;
  stones: number;
  diamondWt: number;
  stoneWt: number;
  materials: number; // metal + diamonds + stones
  makingType: MakingType;
  makingPercent: number | null; // effective % (after discount), null if not %-based
  makingAmount: number;
  subtotal: number; // materials + making
  gst: number;
  total: number; // subtotal + gst
}

// ─────────────────────────────────────────────
// Pure helpers (no component state)
// ─────────────────────────────────────────────
const num = (v: any): number => +v || 0;

const round2 = (v: number): number =>
  Math.round((num(v) + Number.EPSILON) * 100) / 100;

/** Normalises a jewel code so comparisons ignore case / spaces / type */
const normCode = (v: any): string =>
  String(v ?? '')
    .trim()
    .toUpperCase();

const sum = (list: any[], key: string): number =>
  list.reduce((total, row) => total + num(row[key]), 0);

/** ERP diamonds → DiamondRow[] */
function normalizeDiamonds(list: any[] | undefined): DiamondRow[] {
  return (list || []).map((d) => ({
    weight: num(d.diamond_weight ?? d.dia_wt),
    pieces: num(d.diamond_pieces),
    sizeShape: [d.size, d.shape].filter(Boolean).join(' / '),
    rate: num(d.diamond_rate),
    quality: [d.colour, d.clarity].filter(Boolean).join(' '),
    amount: num(d.diamond_amount ?? d.dia_amt),
  }));
}

/** ERP stones → StoneRow[] (accepts either naming style) */
function normalizeStones(list: any[] | undefined): StoneRow[] {
  return (list || []).map((s) => ({
    weight: num(s.stone_weight ?? s.stone_wt),
    pcs: num(s.stone_pieces ?? s.stone_pcs),
    type: s.stone_type ?? s.type ?? '',
    rate: num(s.stone_rate),
    amount: num(s.stone_amount ?? s.stone_amt),
  }));
}

/**
 * Builds the full price breakup for a product.
 * @param makingDiscountPct percentage points to reduce from the making % (gold only)
 */
function buildBreakup(
  item: any,
  diamonds: DiamondRow[],
  stones: StoneRow[],
  makingDiscountPct = 0,
): PriceBreakup {
  const metal = num(item.metal_amt ?? item.metal_amount);
  const diamondAmt = sum(diamonds, 'amount');
  const stoneAmt = sum(stones, 'amount');
  const materials = metal + diamondAmt + stoneAmt;

  const makingCharge = num(item.making_charge);
  const makingAmt = num(item.making_amt);

  let makingType: MakingType = 'none';
  let makingPercent: number | null = null;
  let makingAmount = 0;

  if (makingCharge !== 0) {
    makingType = 'percent';
    makingPercent = Math.max(0, makingCharge - makingDiscountPct);
    makingAmount = (materials * makingPercent) / 100;
  } else if (makingAmt !== 0) {
    makingType = 'fixed';
    makingAmount = makingAmt;
  }

  const subtotal = materials + makingAmount;
  const gst = subtotal * GST_RATE;

  return {
    metal,
    diamonds: diamondAmt,
    stones: stoneAmt,
    diamondWt: sum(diamonds, 'weight'),
    stoneWt: sum(stones, 'weight'),
    materials,
    makingType,
    makingPercent,
    makingAmount,
    subtotal,
    gst,
    total: subtotal + gst,
  };
}

@Component({
  selector: 'app-view-details',
  imports: [
    TitleCasePipe,
    DecimalPipe,
    FormsModule,
    RouterLink,
    InputText,
    Card,
    ButtonModule,
    Drawer,
    TooltipModule,
    FloatLabel,
    Message,
  ],
  templateUrl: './view-details.component.html',
  styleUrl: './view-details.component.css',
})
export class ViewDetailsComponent implements OnInit {
  // ── Dependencies ──
  private route = inject(ActivatedRoute);
  private destroyRef = inject(DestroyRef);
  private apiService = inject(ApiService);
  private saveItemsService = inject(SaveitemsService);
  private messageService = inject(MessageService);

  // ── Product state ──
  searchResult = signal<any[]>([]);
  currentItem = computed(() => this.searchResult()[0] ?? null);
  productImageUrl = signal('');

  /** Normalised rows used by the template */
  diamondRows = computed<DiamondRow[]>(() =>
    normalizeDiamonds(this.currentItem()?.diamonds),
  );
  stoneRows = computed<StoneRow[]>(() =>
    normalizeStones(this.currentItem()?.stones),
  );

  /** Sub category with fallback (ERP sends both `sub_category` and `subcategory`) */
  subCategory = computed(
    () =>
      this.currentItem()?.sub_category || this.currentItem()?.subcategory || '',
  );

  // ── Discount state ──
  userInput: string | number = '';
  /** gold: percentage points taken off the making % */
  makingDiscountPercent = signal(0);
  /** non-gold: flat amount off the grand total */
  flatDiscount = signal(0);

  // ── UI state ──
  visible = false;
  placeholder = 'notfound.svg';

  // ── Favourite list state ──
  myChoiceList = signal<any[]>([]);
  showIndicator = computed(() => this.myChoiceList().length > 0);
  private failedImages = signal<Set<string>>(new Set());

  /** Sum of saved final prices (falls back to grand_total for older saved items) */
  grandTotal = computed(() =>
    this.myChoiceList().reduce(
      (s, i) => s + (num(i.final_price) || num(i.grand_total)),
      0,
    ),
  );

  // ─────────────────────────────────────────
  // Derived pricing
  // ─────────────────────────────────────────
  isGold = computed(() =>
    (this.currentItem()?.product_category ?? '').toLowerCase().includes('gold'),
  );

  /** Price with no discount applied (used as the baseline for discount %) */
  originalPricing = computed<PriceBreakup | null>(() => {
    const item = this.currentItem();
    return item
      ? buildBreakup(item, this.diamondRows(), this.stoneRows(), 0)
      : null;
  });

  /** True when discount should be entered in % (gold with %-based making) */
  usesPercentDiscount = computed(
    () => this.isGold() && this.originalPricing()?.makingType === 'percent',
  );

  /** Price breakup including the making-% discount (gold) */
  pricing = computed<PriceBreakup | null>(() => {
    const item = this.currentItem();
    if (!item) return null;
    const discount = this.usesPercentDiscount()
      ? this.makingDiscountPercent()
      : 0;
    return buildBreakup(item, this.diamondRows(), this.stoneRows(), discount);
  });

  /**
   * Final payable price.
   * - No discount  → equals the grand total (RKJ Price)
   * - Gold (%)     → pricing().total already includes the making discount
   * - Others       → grand total minus the flat discount
   */
  priceAfterDiscount = computed(() => {
    const p = this.pricing();
    if (!p) return 0;
    if (this.usesPercentDiscount()) return p.total;
    return Math.max(0, p.total - this.flatDiscount());
  });

  /**
   * Heart is filled only when THIS product (by jewel_code) is saved
   * AND the saved price equals the price shown now.
   * If the price changed (discount added / removed), the heart is empty,
   * and tapping it updates the saved price.
   */
  favIcon = computed(() => {
    const item = this.currentItem();
    if (!item) return false;
    const code = normCode(item.jewel_code);
    const saved = this.myChoiceList().find(
      (i) => normCode(i?.jewel_code) === code,
    );
    if (!saved) return false;
    return round2(saved.final_price) === round2(this.priceAfterDiscount());
  });

  // ─────────────────────────────────────────
  // Lifecycle
  // ─────────────────────────────────────────
  ngOnInit(): void {
    this.detectStorageKey();
    this.getList();

    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const jewel_code = params.get('jewel_code');
        if (!jewel_code) return;
        this.loadProduct(jewel_code);
      });
  }

  // ─────────────────────────────────────────
  // Saved list storage (keyed by jewel_code)
  // ─────────────────────────────────────────
  private storageKey = SAVED_ITEMS_KEY;

  /**
   * Finds the localStorage key the existing service uses, by looking for the
   * key whose array contains the first item the service returns.
   * Does nothing when the list is empty (the SAVED_ITEMS_KEY fallback is used).
   */
  private detectStorageKey(): void {
    try {
      const first = (this.saveItemsService.getSavedList() || [])[0];
      if (!first) return;
      const code = normCode(first.jewel_code);

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || 'null');
          if (
            Array.isArray(parsed) &&
            parsed.some((x) => normCode(x?.jewel_code) === code)
          ) {
            this.storageKey = key;
            return;
          }
        } catch {
          /* not JSON, skip */
        }
      }
    } catch {
      /* keep fallback key */
    }
  }

  /** Reads the saved list straight from localStorage */
  private readSaved(): any[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(this.storageKey) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private writeSaved(list: any[]): void {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(list));
    } catch (e) {
      console.error('Could not write saved list:', e);
    }
  }

  private isSaved(code: string): boolean {
    const target = normCode(code);
    return this.readSaved().some((i) => normCode(i?.jewel_code) === target);
  }

  /**
   * Insert or update by jewel_code:
   * - jewel_code already saved → that entry is replaced (price updated)
   * - new jewel_code           → appended; other saved items stay untouched
   */
  private upsertSaved(item: any): void {
    const code = normCode(item.jewel_code);
    const list = this.readSaved();
    const index = list.findIndex((i) => normCode(i?.jewel_code) === code);

    if (index >= 0) {
      list[index] = item;
    } else {
      list.push(item);
    }
    this.writeSaved(list);
  }

  /** Removes only the entry with this jewel_code */
  private removeSaved(code: string): void {
    const target = normCode(code);
    this.writeSaved(
      this.readSaved().filter((i) => normCode(i?.jewel_code) !== target),
    );
  }

  /** Reloads the drawer list from storage (new array so the signal updates) */
  getList(): void {
    this.myChoiceList.set([...this.readSaved()]);
  }

  // ─────────────────────────────────────────
  // Product loading (ERP via /api/products/gati/:code)
  // ─────────────────────────────────────────
  private loadProduct(jewel_code: string): void {
    this.resetDiscount();
    this.handleImageLookup(jewel_code);

    this.apiService.getGatiProduct(jewel_code.toUpperCase().trim()).subscribe({
      next: (res: any) => {
        // Server answers { status, data: [product] }
        const list: any[] = Array.isArray(res?.data) ? res.data : [];

        if (!list.length) {
          this.searchResult.set([]);
          this.messageService.add({
            severity: 'error',
            summary: 'Error',
            detail: `No product found for ${jewel_code}`,
          });
          return;
        }

        this.searchResult.set(list);
        this.getList();
      },
      error: (error: any) => {
        console.error('Product load error:', error);
        this.searchResult.set([]);
        this.messageService.add({
          severity: 'error',
          summary: 'Failed',
          detail: 'Could not load the product',
        });
      },
    });
  }

  private handleImageLookup(code: string): void {
    this.productImageUrl.set('');
    const url = `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(code)}.jpg`;

    const img = new Image();
    img.onload = () => this.productImageUrl.set(img.src);
    img.onerror = () => this.productImageUrl.set('');
    img.src = url;
  }

  // ─────────────────────────────────────────
  // Discount
  // ─────────────────────────────────────────
  private resetDiscount(): void {
    this.userInput = '';
    this.makingDiscountPercent.set(0);
    this.flatDiscount.set(0);
  }

  ApplyDiscount(): void {
    const item = this.currentItem();
    if (!item) return;

    const value = Number(this.userInput) || 0;

    // Gold: discount is in % and reduces the making charge %
    if (this.usesPercentDiscount()) {
      this.applyMakingPercentDiscount(item, value);
    } else {
      this.applyFlatDiscount(value);
    }
  }

  private applyMakingPercentDiscount(item: any, percent: number): void {
    const maxPercent = num(item.making_charge);

    if (percent < 0 || percent > maxPercent) {
      this.makingDiscountPercent.set(0);
      this.userInput = '';
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: `Discount must be between 0 and ${maxPercent}% (the making charge)`,
      });
      return;
    }

    this.makingDiscountPercent.set(percent);
    this.notifyDiscount(percent > 0);
  }

  private applyFlatDiscount(amount: number): void {
    const total = this.pricing()?.total ?? 0;

    if (amount <= 0) {
      this.flatDiscount.set(0);
      return;
    }

    if (amount > total) {
      this.flatDiscount.set(0);
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: `Discount can't be greater than the total price (${total.toFixed(2)})`,
      });
      return;
    }

    this.flatDiscount.set(amount);
    this.notifyDiscount(true);
  }

  private notifyDiscount(show: boolean): void {
    if (!show) return;
    this.messageService.add({
      severity: 'success',
      summary: 'Success',
      detail: 'Discount applied successfully',
    });
  }

  // ─────────────────────────────────────────
  // Save / favourites
  // ─────────────────────────────────────────

  /**
   * Heart button:
   * - heart filled (saved with the same price) → remove this jewel_code
   * - otherwise → save it, or UPDATE the price if this jewel_code is already saved
   * final_price is always stored (grand total when no discount is added).
   */
  finalize(): void {
    const item = this.currentItem();
    const pricing = this.pricing();
    if (!item || !pricing) return;

    if (this.favIcon()) {
      this.removeSaved(item.jewel_code);
    } else {
      this.upsertSaved({
        ...item,
        final_price: round2(this.priceAfterDiscount()),
        grand_total: round2(pricing.total),
        discount_amount: this.usesPercentDiscount() ? 0 : this.flatDiscount(),
        discount_percent: this.usesPercentDiscount()
          ? this.makingDiscountPercent()
          : 0,
        applied_making_percent: pricing.makingPercent,
      });
    }

    this.getList();
  }

  /** Trash button in the drawer: removes only that jewel_code */
  removeItemfromfavList(code: string): void {
    this.removeSaved(code);
    this.getList();
  }

  favImage(code: string): string {
    return this.failedImages().has(code)
      ? this.placeholder
      : `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(code)}.jpg`;
  }

  onFavImgError(code: string): void {
    this.failedImages.update((s) => new Set(s).add(code));
  }
}
