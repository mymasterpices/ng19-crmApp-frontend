import {
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  OnInit,
  signal,
  ViewChild,
  viewChildren,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DecimalPipe, TitleCasePipe, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { InputText } from 'primeng/inputtext';
import { Card } from 'primeng/card';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { FloatLabel } from 'primeng/floatlabel';
import { Message } from 'primeng/message';
import { ConfirmationService, MessageService } from 'primeng/api';
import { ImageModule } from 'primeng/image';
import { ApiService } from '../../../services/api.service';
import { SaveitemsService } from '../../../services/saveitems.service';
import { environment } from '../../../../environments/environment';
import { IconFieldModule } from 'primeng/iconfield';
import { InputIconModule } from 'primeng/inputicon';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { Observable, Subject, forkJoin, of } from 'rxjs';
import { CarouselModule, CarouselPageEvent } from 'primeng/carousel';

import {
  MediaItem,
  ProductMediaService,
} from '../../../services/product-media.service';

import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  filter,
  map,
  switchMap,
  take,
  tap,
} from 'rxjs/operators';
import { CustomerCartService } from '../../../services/customercart/customerCart.service';
import { AuthService } from '../../../services/auth.service';

// ─────────────────────────────────────────────
// Types & constants
// ─────────────────────────────────────────────
const GST_RATE = 0.03;

/**
 * Maximum discount allowed, as a % of the value it applies to.
 * Kept separate so each can be changed on its own.
 * The cap applies in both modes: in ₹ mode the limit is this % of the value.
 */
const MAX_DIAMOND_DISCOUNT_PCT = 35;
const MAX_STONE_DISCOUNT_PCT = 35;

/** Search box: minimum tag length before an automatic search is made */
const MIN_TAG_LENGTH = 6;
/** Search box: wait this long after the last keystroke before searching */
const SEARCH_DEBOUNCE_MS = 600;

/**
 * localStorage key of the saved (favourite) list.
 * IMPORTANT: this must be the same key your SaveitemsService uses.
 * If the list already has items, the component detects the key by itself;
 * this value is only the fallback (e.g. when the list is still empty).
 */
const SAVED_ITEMS_KEY = 'savedItems';

/**
 * Related-product rules: letter prefix of the open product → prefixes of its set items.
 * Digits are kept as they are: DN00651 → DNE00651.
 * Add more families here (e.g. ring / bangle / pendant) without touching anything else.
 */
const RELATED_PREFIXES: Record<string, string[]> = {
  DN: ['DNE'], // diamond necklace → diamond earring
  DNE: ['DN'], // diamond earring  → diamond necklace
};

/** Related-product card data */
interface RelatedProduct {
  code: string;
  category: string;
  total: number; // RKJ price inc. GST, no discount
}

type MakingType = 'percent' | 'fixed' | 'none';

/** How a discount value typed by the user is read */
type DiscountMode = 'amount' | 'percent';

type DiscountKind = 'diamond' | 'stone' | 'making';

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
  diamonds: number; // diamond value BEFORE discount
  stones: number; // stone value BEFORE discount
  diamondDiscount: number; // ₹ off diamonds
  stoneDiscount: number; // ₹ off stones
  netDiamonds: number; // diamonds - diamondDiscount
  netStones: number; // stones - stoneDiscount
  diamondWt: number;
  stoneWt: number;
  diamondPcs: number; // total diamond pieces
  stonePcs: number; // total stone pieces
  diamondAvgRate: number; // diamond value (before discount) / total carats
  stoneAvgRate: number; // stone value (before discount) / total carats
  diamondAvgRateNet: number; // diamond value (after discount) / total carats
  stoneAvgRateNet: number; // stone value (after discount) / total carats
  materials: number; // metal + diamonds + stones (before discount, base for making %)
  makingType: MakingType;
  makingPercentBefore: number | null; // making % before discount
  makingPercent: number | null; // effective making % (after discount)
  makingAmountBefore: number; // making before discount
  makingAmount: number; // making after discount
  makingDiscount: number; // ₹ saved on making
  totalDiscount: number; // diamond + stone + making discount
  subtotal: number; // metal + making + netDiamonds + netStones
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

/** DN00651 → ['DNE00651'] ; codes that don't match LETTERS+DIGITS → [] */
function relatedCodes(code: string): string[] {
  const match = normCode(code).match(/^([A-Z]+)(\d+)$/);
  if (!match) return [];
  const [, prefix, digits] = match;
  return (RELATED_PREFIXES[prefix] ?? []).map((p) => p + digits);
}

/** Same response shapes handleProductResponse accepts → first product or null */
function firstProduct(res: any): any | null {
  const list: any[] = Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res)
      ? res
      : res?.data
        ? [res.data]
        : [];
  return list[0] ?? null;
}

/**
 * Builds the full price breakup for a product.
 *
 * All three discounts arrive here already converted to ₹ amounts
 * (the component turns a typed % into ₹ before calling this):
 *   - diamondDisc: ₹ off the diamond value
 *   - stoneDisc:   ₹ off the stone value
 *   - makingDisc:  ₹ off the making charge
 * Each one is capped at the value it applies to.
 *
 * Making is always calculated on the undiscounted material value.
 */
function buildBreakup(
  item: any,
  diamonds: DiamondRow[],
  stones: StoneRow[],
  diamondDisc = 0,
  stoneDisc = 0,
  makingDisc = 0,
): PriceBreakup {
  const metal = num(item.metal_amt ?? item.metal_amount);
  const diamondAmt = sum(diamonds, 'amount');
  const stoneAmt = sum(stones, 'amount');
  const materials = metal + diamondAmt + stoneAmt;

  const diamondWt = sum(diamonds, 'weight');
  const stoneWt = sum(stones, 'weight');

  // ── Making ──
  const makingCharge = num(item.making_charge);
  const makingAmt = num(item.making_amt);

  let makingType: MakingType = 'none';
  let makingPercentBefore: number | null = null;
  let makingAmountBefore = 0;

  if (makingCharge !== 0) {
    makingType = 'percent';
    makingPercentBefore = makingCharge;
    makingAmountBefore = (materials * makingCharge) / 100;
  } else if (makingAmt !== 0) {
    makingType = 'fixed';
    makingAmountBefore = makingAmt;
  }

  const makingDiscount = Math.min(Math.max(0, makingDisc), makingAmountBefore);
  const makingAmount = makingAmountBefore - makingDiscount;
  // effective making % after the discount (only for %-based making)
  const makingPercent =
    makingType === 'percent'
      ? materials > 0
        ? (makingAmount / materials) * 100
        : 0
      : null;

  // ── Diamond / stone discounts (capped at the value they apply to) ──
  const diamondDiscount = Math.min(Math.max(0, diamondDisc), diamondAmt);
  const stoneDiscount = Math.min(Math.max(0, stoneDisc), stoneAmt);
  const netDiamonds = diamondAmt - diamondDiscount;
  const netStones = stoneAmt - stoneDiscount;

  const subtotal = metal + makingAmount + netDiamonds + netStones;
  const gst = subtotal * GST_RATE;

  return {
    metal,
    diamonds: diamondAmt,
    stones: stoneAmt,
    diamondDiscount,
    stoneDiscount,
    netDiamonds,
    netStones,
    diamondWt,
    stoneWt,
    diamondPcs: sum(diamonds, 'pieces'),
    stonePcs: sum(stones, 'pcs'),
    diamondAvgRate: diamondWt > 0 ? diamondAmt / diamondWt : 0,
    stoneAvgRate: stoneWt > 0 ? stoneAmt / stoneWt : 0,
    diamondAvgRateNet: diamondWt > 0 ? netDiamonds / diamondWt : 0,
    stoneAvgRateNet: stoneWt > 0 ? netStones / stoneWt : 0,
    materials,
    makingType,
    makingPercentBefore,
    makingPercent,
    makingAmountBefore,
    makingAmount,
    makingDiscount,
    totalDiscount: diamondDiscount + stoneDiscount + makingDiscount,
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
    TooltipModule,
    Message,
    ImageModule,
    IconFieldModule,
    InputIconModule,
    ConfirmDialogModule,
    CarouselModule,
    FloatLabel,
  ],
  templateUrl: './view-details.component.html',
  styleUrl: './view-details.component.css',
  providers: [ConfirmationService],
})
export class ViewDetailsComponent implements OnInit {
  // ── Dependencies ──
  private route = inject(ActivatedRoute);
  private destroyRef = inject(DestroyRef);
  private apiService = inject(ApiService);
  private saveItemsService = inject(SaveitemsService);
  private messageService = inject(MessageService);
  private router = inject(Router);
  private location = inject(Location);
  private confirmationService = inject(ConfirmationService);
  private _authService = inject(AuthService);

  get userRole(): string {
    return this._authService.getUserRole();
  }

  goBack(fallback = '/products/product-search'): void {
    // history.length > 1 means there is a previous page in this tab
    if (window.history.length > 1) {
      this.location.back();
    } else {
      this.router.navigateByUrl(fallback);
    }
  }

  // tag number typed in the search box
  searchCode = '';

  /** the search box, so the keyboard can be closed once a product is found */
  @ViewChild('searchInput') private searchInput?: ElementRef<HTMLInputElement>;

  /** true while a product request is in flight */
  loading = signal(false);

  /** every product load goes through here (switchMap cancels stale requests) */
  private load$ = new Subject<string>();
  /** raw keystrokes of the search box (debounced) */
  private search$ = new Subject<string>();

  // ── Product state ──
  searchResult = signal<any[]>([]);
  currentItem = computed(() => this.searchResult()[0] ?? null);
  productImageUrl = signal('');

  // ── Nextcloud videos + carousel ──
  private productMediaService = inject(ProductMediaService);
  private videos$ = new Subject<string>();
  productVideos = signal<MediaItem[]>([]);
  private mediaVideos =
    viewChildren<ElementRef<HTMLVideoElement>>('mediaVideo');

  /** carousel slides: your SyncDrive image first, then Nextcloud videos */
  media = computed<MediaItem[]>(() => {
    const img = this.productImageUrl();
    return [
      ...(img
        ? [
            {
              type: 'image' as const,
              url: img,
              title: this.currentItem()?.jewel_code ?? '',
            },
          ]
        : []),
      ...this.productVideos(),
    ];
  });

  /** index of the slide on screen (drives arrows, thumbnails and dots) */
  mediaPage = signal(0);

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

  /** true → diamond + stone discounts, false → making + stone discounts */
  hasDiamond = computed(() => this.diamondRows().length > 0);

  // ── Discount state ──
  /** raw input values bound to the inputs */
  diamondInput: string | number = '';
  stoneInput: string | number = '';
  makingInput: string | number = '';

  /** ₹ / % toggle of each discount */
  diamondMode = signal<DiscountMode>('percent');
  stoneMode = signal<DiscountMode>('percent');
  makingMode = signal<DiscountMode>('percent');

  /** applied values, in the unit of the matching mode (₹ or %) */
  diamondValue = signal(0);
  stoneValue = signal(0);
  makingValue = signal(0);

  placeholder = 'notfound.svg';

  /** discount caps, exposed for the hint texts */
  readonly maxDiamondPct = MAX_DIAMOND_DISCOUNT_PCT;
  readonly maxStonePct = MAX_STONE_DISCOUNT_PCT;

  // collapsible panels in the price table (all collapsed by default)
  metalOpen = signal(false);
  diamondOpen = signal(false);
  stoneOpen = signal(false);

  // ── Favourite list state ──
  myChoiceList = signal<any[]>([]);

  // ── Related products ──
  relatedProducts = signal<RelatedProduct[]>([]);
  relatedLoading = signal(false);
  /** every related lookup goes through here (switchMap drops stale results) */
  private related$ = new Subject<string>();

  private failedImages = signal<Set<string>>(new Set());

  /** Sum of saved final prices (falls back to grand_total for older saved items) */
  grandTotal = computed(() =>
    this.myChoiceList().reduce(
      (s, i) => s + (num(i.final_price) || num(i.grand_total)),
      0,
    ),
  );

  /** Sum of the discounts of all saved items */
  cartDiscountTotal = computed(() =>
    this.myChoiceList().reduce((s, i) => s + num(i.discount_amount), 0),
  );

  // ─────────────────────────────────────────
  // Derived pricing
  // ─────────────────────────────────────────

  /** Undiscounted price (used for limits and for converting % to ₹) */
  originalPricing = computed<PriceBreakup | null>(() => {
    const item = this.currentItem();
    return item
      ? buildBreakup(item, this.diamondRows(), this.stoneRows())
      : null;
  });

  /** Max allowed value of each discount in its current mode */
  maxDiamondDiscount = computed(() => this.diamondMaxFor(this.diamondMode()));
  maxStoneDiscount = computed(() => this.stoneMaxFor(this.stoneMode()));
  maxMakingDiscount = computed(() => this.makingMaxFor(this.makingMode()));

  /** Typed values converted to ₹ amounts */
  diamondDiscountAmt = computed(() => {
    const o = this.originalPricing();
    if (!o) return 0;
    const v = this.diamondValue();
    return this.diamondMode() === 'percent' ? (o.diamonds * v) / 100 : v;
  });

  stoneDiscountAmt = computed(() => {
    const o = this.originalPricing();
    if (!o) return 0;
    const v = this.stoneValue();
    return this.stoneMode() === 'percent' ? (o.stones * v) / 100 : v;
  });

  makingDiscountAmt = computed(() => {
    const o = this.originalPricing();
    if (!o) return 0;
    const v = this.makingValue();
    if (v <= 0) return 0; // empty / 0 = no discount

    if (this.makingMode() === 'amount') return v;

    if (o.makingType === 'percent') {
      // typed % = the rate the customer should pay (e.g. 18% → 7%)
      const before = o.makingPercentBefore ?? 0;
      return (o.materials * Math.max(0, before - v)) / 100;
    }
    // fixed making: % of the fixed amount
    return (o.makingAmountBefore * v) / 100;
  });

  /** true → typed % is the EFFECTIVE making rate (only for %-based making) */
  makingIsEffective = computed(
    () =>
      this.makingMode() === 'percent' &&
      this.originalPricing()?.makingType === 'percent',
  );

  /** Price breakup including all applied discounts */
  pricing = computed<PriceBreakup | null>(() => {
    const item = this.currentItem();
    if (!item) return null;
    const hasDia = this.hasDiamond();
    return buildBreakup(
      item,
      this.diamondRows(),
      this.stoneRows(),
      hasDia ? this.diamondDiscountAmt() : 0,
      this.stoneDiscountAmt(),
      hasDia ? 0 : this.makingDiscountAmt(),
    );
  });

  /**
   * Final payable price (RKJ Price after discounts, inc. GST).
   * Equals the grand total when no discount is applied.
   */
  priceAfterDiscount = computed(() => this.pricing()?.total ?? 0);

  /** The saved list entry of the product currently open (if any) */
  savedItem = computed(() => {
    const item = this.currentItem();
    if (!item) return null;
    const code = normCode(item.jewel_code);
    return (
      this.myChoiceList().find((i) => normCode(i?.jewel_code) === code) ?? null
    );
  });

  /**
   * true when the open product differs from its saved cart entry
   * (a discount was changed, or the ERP price moved since it was saved).
   */
  hasUnsavedChanges = computed(() => {
    const saved = this.savedItem();
    const p = this.pricing();
    if (!saved || !p) return false;

    const same = (a: any, b: number) => round2(num(a)) === round2(b);
    return !(
      same(saved.final_price, p.total) &&
      same(saved.gst_amount ?? saved.gst, p.gst) &&
      same(saved.diamond_discount_amount, p.diamondDiscount) &&
      same(saved.stone_discount_amount, p.stoneDiscount) &&
      same(saved.making_discount_amount, p.makingDiscount) &&
      // older entries saved without the new fields → offer an update
      saved.total_diamond_cost !== undefined &&
      saved.total_stone_cost !== undefined
    );
  });

  /**
   * Which cart button to show:
   *  'add'    → product not in the cart
   *  'update' → in the cart, but something changed
   *  'added'  → in the cart and nothing changed (button disabled)
   */
  cartAction = computed<'add' | 'update' | 'added'>(() => {
    if (!this.savedItem()) return 'add';
    return this.hasUnsavedChanges() ? 'update' : 'added';
  });

  cartButtonLabel = computed(
    () => ({ add: 'Add', update: 'Update', added: 'Added' })[this.cartAction()],
  );

  cartButtonIcon = computed(
    () =>
      ({
        add: 'pi pi-shopping-cart',
        update: 'pi pi-refresh',
        added: 'pi pi-check',
      })[this.cartAction()],
  );

  // ─────────────────────────────────────────
  // Lifecycle
  // ─────────────────────────────────────────
  ngOnInit(): void {
    this.detectStorageKey();
    this.getList();

    // ── related products: only the LATEST product's lookup is used ──
    // IMPORTANT: this must be subscribed BEFORE route.paramMap below.
    // paramMap fires immediately on subscribe → load$ → prepareLoad →
    // related$.next(); a plain Subject drops values sent before anyone listens.
    this.related$
      .pipe(
        map(relatedCodes),
        tap((codes) => {
          this.relatedProducts.set([]);
          this.relatedLoading.set(codes.length > 0);
        }),
        switchMap((codes) =>
          codes.length
            ? forkJoin(codes.map((c) => this.fetchRelated(c)))
            : of([] as (RelatedProduct | null)[]),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((list) => {
        this.relatedProducts.set(list.filter((r): r is RelatedProduct => !!r));
        this.relatedLoading.set(false);
      });

    // ── product loading: only the LATEST request's answer is used ──
    this.load$
      .pipe(
        map(normCode),
        filter((code) => !!code),
        tap((code) => this.prepareLoad(code)),
        switchMap((code) =>
          this.apiService.getGatiProduct(code).pipe(
            map((res: any) => ({ code, res, error: null as any })),
            catchError((error) => of({ code, res: null as any, error })),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ code, res, error }) =>
        this.handleProductResponse(code, res, error),
      );

    // ── Nextcloud videos: only the LATEST product's lookup is used ──
    this.videos$
      .pipe(
        tap(() => this.productVideos.set([])),
        switchMap((code) =>
          this.productMediaService
            .getVideos(code)
            .pipe(catchError(() => of([] as MediaItem[]))),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((videos) => this.productVideos.set(videos));

    // ── route → load ──
    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const jewel_code = params.get('jewel_code');
        if (!jewel_code) return;
        this.load$.next(jewel_code);
      });

    // ── search box: wait until the user stops typing ──
    this.search$
      .pipe(
        map(normCode),
        debounceTime(SEARCH_DEBOUNCE_MS),
        distinctUntilChanged(),
        filter((code) => code.length >= MIN_TAG_LENGTH),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((code) => this.searchTag(code));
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

  private customerCart = inject(CustomerCartService);

  private writeSaved(list: any[]): void {
    this.customerCart.sync(list);
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(list));
    } catch (e) {
      console.error('Could not write saved list:', e);
    }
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

  /** Reloads the list from storage (new array so the signal updates) */
  getList(): void {
    this.myChoiceList.set([...this.readSaved()]);
  }

  // ─────────────────────────────────────────
  // Product loading (ERP via /api/products/gati/:code)
  // ─────────────────────────────────────────
  /** Resets the screen before a new product request */
  private prepareLoad(code: string): void {
    this.loading.set(true);
    // clear the old product right away → the "Searching product..." box shows
    this.searchResult.set([]);
    this.resetDiscount();
    this.metalOpen.set(false);
    this.diamondOpen.set(false);
    this.stoneOpen.set(false);
    this.handleImageLookup(code);

    this.videos$.next(code);
    this.mediaPage.set(0);
    // look up the matching set items (runs alongside the main request)
    this.related$.next(code);
  }

  private handleProductResponse(code: string, res: any, error: any): void {
    this.loading.set(false);

    if (error) {
      console.error('Product load error:', error);
      this.searchResult.set([]);
      this.messageService.add({
        severity: 'error',
        summary: 'Failed',
        detail: error?.error?.message || `Could not load the product ${code}`,
      });
      return;
    }

    // Server answers { status, data: [product] } (or a single object / array)
    const list: any[] = Array.isArray(res?.data)
      ? res.data
      : Array.isArray(res)
        ? res
        : res?.data
          ? [res.data]
          : [];

    if (!list.length) {
      this.searchResult.set([]);
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: `No product found for ${code}`,
      });
      return;
    }

    this.searchResult.set(list);
    this.getList();
    // product found → close the on-screen keyboard
    this.searchInput?.nativeElement.blur();
    // product already in the list → bring back its saved discounts
    this.restoreSavedDiscount(code);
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
  // Discounts
  //  - diamond (products with diamonds): ₹ or %
  //  - stone:                            ₹ or %
  //  - making (products without diamonds): ₹ or %
  // ─────────────────────────────────────────

  /**
   * Max diamond / stone discount for a given mode:
   *  - % mode → MAX_..._PCT
   *  - ₹ mode → MAX_..._PCT of the undiscounted value (rounded down to paise)
   */
  private diamondMaxFor(mode: DiscountMode): number {
    if (mode === 'percent') return MAX_DIAMOND_DISCOUNT_PCT;
    const value = this.originalPricing()?.diamonds ?? 0;
    return Math.floor(value * MAX_DIAMOND_DISCOUNT_PCT) / 100;
  }

  private stoneMaxFor(mode: DiscountMode): number {
    if (mode === 'percent') return MAX_STONE_DISCOUNT_PCT;
    const value = this.originalPricing()?.stones ?? 0;
    return Math.floor(value * MAX_STONE_DISCOUNT_PCT) / 100;
  }

  /** Max making discount for a given mode (uses the undiscounted price) */
  private makingMaxFor(mode: DiscountMode): number {
    const o = this.originalPricing();
    if (!o) return 0;
    if (mode === 'amount') return o.makingAmountBefore;
    return o.makingType === 'percent' ? (o.makingPercentBefore ?? 0) : 100;
  }

  private resetDiscount(): void {
    this.diamondInput = '';
    this.stoneInput = '';
    this.makingInput = '';
    this.diamondMode.set('percent');
    this.stoneMode.set('percent');
    this.makingMode.set('percent');
    this.diamondValue.set(0);
    this.stoneValue.set(0);
    this.makingValue.set(0);
  }

  /**
   * If this product is already in the saved list, put its saved discounts
   * (mode + value) back into the inputs and the price table.
   * Values are capped at the current limits (in case the ERP price changed).
   * Items saved before the ₹/% toggle existed are read from the old fields.
   */
  private restoreSavedDiscount(code: string): void {
    const target = normCode(code);
    const saved = this.readSaved().find(
      (i) => normCode(i?.jewel_code) === target,
    );
    if (!saved) return;

    const o = this.originalPricing();
    if (!o) return;

    // ── diamond ──
    if (this.hasDiamond()) {
      const mode: DiscountMode =
        saved.diamond_discount_mode === 'percent' ? 'percent' : 'amount';
      const raw =
        saved.diamond_discount_value !== undefined
          ? num(saved.diamond_discount_value)
          : num(saved.diamond_discount_amount);
      const v = Math.min(raw, this.diamondMaxFor(mode));
      if (v > 0) {
        this.diamondMode.set(mode);
        this.diamondValue.set(v);
        this.diamondInput = v;
      }
    } else {
      // ── making (products without diamonds) ──
      let mode: DiscountMode = 'percent';
      let raw = num(saved.making_discount_percent);
      let isOldPoints = true; // old items stored "points off the rate"
      if (saved.making_discount_mode) {
        mode = saved.making_discount_mode === 'amount' ? 'amount' : 'percent';
        raw = num(saved.making_discount_value);
        isOldPoints = saved.making_discount_basis !== 'effective';
      }

      // convert an old "points off" value into the effective rate
      if (
        mode === 'percent' &&
        isOldPoints &&
        o.makingType === 'percent' &&
        raw > 0
      ) {
        raw = Math.max(0, (o.makingPercentBefore ?? 0) - raw);
      }

      const v = Math.min(raw, this.makingMaxFor(mode));
      if (v > 0) {
        this.makingMode.set(mode);
        this.makingValue.set(v);
        this.makingInput = v;
      }
    }

    // ── stone ──
    if (this.stoneRows().length > 0) {
      const mode: DiscountMode =
        saved.stone_discount_mode === 'percent' ? 'percent' : 'amount';
      const raw =
        saved.stone_discount_value !== undefined
          ? num(saved.stone_discount_value)
          : num(saved.stone_discount_amount);
      const v = Math.min(raw, this.stoneMaxFor(mode));
      if (v > 0) {
        this.stoneMode.set(mode);
        this.stoneValue.set(v);
        this.stoneInput = v;
      }
    }
  }

  // ── ₹ / % toggles (switching clears that field's value) ──
  setDiscountMode(kind: DiscountKind, mode: DiscountMode): void {
    if (kind === 'diamond') {
      if (this.diamondMode() === mode) return;
      this.diamondMode.set(mode);
      this.diamondValue.set(0);
      this.diamondInput = '';
    } else if (kind === 'stone') {
      if (this.stoneMode() === mode) return;
      this.stoneMode.set(mode);
      this.stoneValue.set(0);
      this.stoneInput = '';
    } else {
      if (this.makingMode() === mode) return;
      this.makingMode.set(mode);
      this.makingValue.set(0);
      this.makingInput = '';
    }
  }

  /** (change) handlers of the three discount inputs */
  applyDiamondDiscount(): void {
    this.applyDiscount('diamond');
  }
  applyStoneDiscount(): void {
    this.applyDiscount('stone');
  }
  applyMakingDiscount(): void {
    this.applyDiscount('making');
  }

  private applyDiscount(kind: DiscountKind): void {
    const cfg = {
      diamond: {
        label: 'Diamond',
        input: this.diamondInput,
        mode: this.diamondMode(),
        max: this.maxDiamondDiscount(),
        set: (v: number) => this.diamondValue.set(v),
        clear: () => (this.diamondInput = ''),
      },
      stone: {
        label: 'Stone',
        input: this.stoneInput,
        mode: this.stoneMode(),
        max: this.maxStoneDiscount(),
        set: (v: number) => this.stoneValue.set(v),
        clear: () => (this.stoneInput = ''),
      },
      making: {
        label: 'Making',
        input: this.makingInput,
        mode: this.makingMode(),
        max: this.maxMakingDiscount(),
        set: (v: number) => this.makingValue.set(v),
        clear: () => (this.makingInput = ''),
      },
    }[kind];

    const value = Number(cfg.input) || 0;

    if (value < 0 || value > cfg.max) {
      cfg.set(0);
      cfg.clear();
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail:
          cfg.mode === 'percent'
            ? `${cfg.label} discount must be between 0 and ${cfg.max}%`
            : `${cfg.label} discount must be between 0 and ₹${cfg.max.toFixed(2)}`,
      });
      return;
    }

    cfg.set(value);
    this.notifyDiscount(value > 0, cfg.label);
  }

  private notifyDiscount(show: boolean, label: string): void {
    if (!show) return;
    this.messageService.add({
      severity: 'success',
      summary: 'Success',
      detail: `${label} discount applied successfully`,
    });
  }

  // ─────────────────────────────────────────
  // Save / cart
  // ─────────────────────────────────────────

  /**
   * Cart button: "Add to Cart" for a new product, "Update Cart" when the
   * saved entry changed. Does nothing when the entry is already up to date.
   * It never removes from the cart.
   *
   * Saved for the cart page:
   *  - price_before_discount / subtotal_before_discount (undiscounted)
   *  - subtotal, gst_amount, gst_rate, final_price (after discount)
   *  - total_diamond_cost / total_stone_cost (after discount) + before-discount values
   *  - metal / making amounts (before and after discount)
   *  - discount_amount (before GST) and total_saving (incl. GST reduction)
   */
  finalize(): void {
    const item = this.currentItem();
    const pricing = this.pricing();
    if (!item || !pricing) return;
    if (this.cartAction() === 'added') return; // nothing changed

    const orig = this.originalPricing();
    const hasDia = this.hasDiamond();
    const isUpdate = this.cartAction() === 'update';

    this.upsertSaved({
      ...item,

      // ── final payable (after discount, incl. GST) ──
      final_price: round2(this.priceAfterDiscount()),
      grand_total: round2(pricing.total),

      // ── before discount ──
      price_before_discount: round2(orig?.total ?? 0), // incl. GST
      subtotal_before_discount: round2(orig?.subtotal ?? 0), // excl. GST

      // ── after discount ──
      subtotal: round2(pricing.subtotal), // A + B + C, before GST
      gst_rate: GST_RATE * 100, // 3
      gst_amount: round2(pricing.gst), // GST amount in ₹ (after discount)
      gst: round2(pricing.gst), // same value, kept for older screens
      gst_amount_before_discount: round2(orig?.gst ?? 0),

      // ── metal / making ──
      metal_value: round2(pricing.metal),
      making_amount_before: round2(pricing.makingAmountBefore),
      making_amount_final: round2(pricing.makingAmount),

      // ── diamond ──
      total_diamond_cost: round2(pricing.netDiamonds), // after discount
      total_diamond_cost_before_discount: round2(pricing.diamonds),
      diamond_amount: round2(pricing.diamonds), // before discount (older screens)
      net_diamond_amount: round2(pricing.netDiamonds), // after discount (older screens)
      diamond_weight_total: round2(pricing.diamondWt),
      diamond_avg_rate_before_discount: round2(pricing.diamondAvgRate),
      diamond_avg_rate: round2(pricing.diamondAvgRateNet), // after discount
      diamond_pieces_total: pricing.diamondPcs,

      // ── stone ──
      total_stone_cost: round2(pricing.netStones), // after discount
      total_stone_cost_before_discount: round2(pricing.stones),
      stone_amount: round2(pricing.stones), // before discount (older screens)
      net_stone_amount: round2(pricing.netStones), // after discount (older screens)
      stone_weight_total: round2(pricing.stoneWt),
      stone_avg_rate_before_discount: round2(pricing.stoneAvgRate),
      stone_avg_rate: round2(pricing.stoneAvgRateNet), // after discount
      stone_pieces_total: pricing.stonePcs,

      // ── discounts ──
      // total discount (diamond + stone + making), before GST – used by the lists
      discount_amount: round2(pricing.totalDiscount),
      // real saving for the customer, including the GST reduction
      total_saving: round2((orig?.total ?? 0) - pricing.total),

      // resolved ₹ amounts
      diamond_discount_amount: round2(pricing.diamondDiscount),
      stone_discount_amount: round2(pricing.stoneDiscount),
      making_discount_amount: round2(pricing.makingDiscount),

      // what the user typed + its mode (restored when the product is reopened)
      diamond_discount_mode: this.diamondMode(),
      diamond_discount_value: hasDia ? this.diamondValue() : 0,
      stone_discount_mode: this.stoneMode(),
      stone_discount_value: this.stoneValue(),
      making_discount_mode: this.makingMode(),
      making_discount_value: hasDia ? 0 : this.makingValue(),
      making_discount_basis: 'effective', // typed % is the effective rate

      // kept for older screens that still read these
      making_discount_percent:
        !hasDia && this.makingIsEffective() && this.makingValue() > 0
          ? (pricing.makingPercentBefore ?? 0) - this.makingValue()
          : 0,
    });

    this.getList();

    this.messageService.add({
      severity: 'success',
      summary: 'Success',
      detail: isUpdate ? 'Cart updated' : 'Added to cart',
    });
  }

  /** Search box keystrokes → debounced search (see ngOnInit) */
  onCodeChange(value: string): void {
    this.searchCode = value ?? '';
    this.search$.next(this.searchCode);
  }

  /** Enter key in the search box → search right away, any length */
  searchNow(event?: Event): void {
    this.searchTag(this.searchCode);
    if (event) this.closeKeyboard(event);
  }

  searchTag(value: string = this.searchCode): void {
    const code = normCode(value);
    if (!code) return;

    // already open and loaded → nothing to do
    if (code === normCode(this.currentItem()?.jewel_code)) return;

    // same URL (e.g. the last try failed) → the router would not fire again,
    // so reload directly
    const routeCode = normCode(this.route.snapshot.paramMap.get('jewel_code'));
    if (code === routeCode) {
      this.load$.next(code);
      return;
    }

    // the route change triggers the load through the paramMap subscription
    this.router.navigate(['/view-details', code]);
  }

  // ─────────────────────────────────────────
  // Related products
  // ─────────────────────────────────────────

  /** Loads one related product; a missing code or an error → null (skipped) */
  private fetchRelated(code: string): Observable<RelatedProduct | null> {
    return this.apiService.getGatiProduct(code).pipe(
      take(1), // forkJoin needs each request to complete
      map((res: any) => {
        const item = firstProduct(res);
        if (!item) return null;
        const p = buildBreakup(
          item,
          normalizeDiamonds(item.diamonds),
          normalizeStones(item.stones),
        );
        return {
          code: normCode(item.jewel_code ?? code),
          category: [
            item.product_category,
            item.sub_category || item.subcategory,
          ]
            .filter(Boolean)
            .join(' - '),
          total: p.total,
        };
      }),
      catchError(() => of(null)),
    );
  }

  /** Click on a related card → open it on this same page */
  openRelated(code: string): void {
    this.searchCode = code; // show it in the search box too
    this.searchTag(code); // same path as a normal search
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Trash button in the lists: removes only that jewel_code */
  removeItemfromfavList(code: string): void {
    this.confirmationService.confirm({
      header: 'Remove item',
      message: ' Applied discount on item will be lost too.',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Remove',
      rejectLabel: 'Cancel',
      rejectButtonProps: {
        label: 'Cancel',
        outlined: true,
        severity: 'secondary',
      },
      acceptButtonProps: {
        label: 'Delete',
        severity: 'danger',
      },

      accept: () => {
        this.removeSaved(code);
        this.getList();
      },
    });
  }

  /** "Clear all" in the cart card: removes every item, after asking */
  clearCart(): void {
    this.confirmationService.confirm({
      header: 'Clear cart',
      message:
        'Remove all items from the cart? Applied discounts will be lost too.',
      icon: 'pi pi-exclamation-triangle',
      rejectButtonProps: {
        label: 'Cancel',
        outlined: true,
        severity: 'secondary',
      },
      acceptButtonProps: {
        label: 'Clear all',
        severity: 'danger',
      },
      accept: () => {
        this.writeSaved([]);
        this.getList();
      },
    });
  }

  /** true when the list entry is the product currently open */
  isCurrent(code: string): boolean {
    return normCode(code) === normCode(this.currentItem()?.jewel_code);
  }

  favImage(code: string): string {
    return this.failedImages().has(code)
      ? this.placeholder
      : `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(code)}.jpg`;
  }

  onFavImgError(code: string): void {
    this.failedImages.update((s) => new Set(s).add(code));
  }

  /** Closes the on-screen keyboard by removing focus from the input */
  closeKeyboard(event: Event): void {
    (event.target as HTMLElement | null)?.blur();
  }

  /** carousel swipe / page change */
  onMediaPage(e: CarouselPageEvent): void {
    this.pauseVideos();
    this.mediaPage.set(e.page ?? 0);
  }

  /** arrows, thumbnails and dots (wraps around at both ends) */
  goToMedia(index: number): void {
    const count = this.media().length;
    if (!count) return;
    this.pauseVideos();
    this.mediaPage.set((index + count) % count);
  }

  private pauseVideos(): void {
    this.mediaVideos().forEach((v) => v.nativeElement.pause());
  }
}
