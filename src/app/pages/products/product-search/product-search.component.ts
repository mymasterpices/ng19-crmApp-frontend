import {
  Component,
  computed,
  effect,
  inject,
  OnDestroy,
  OnInit,
  signal,
  untracked,
} from '@angular/core';
import {
  FormControl,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';

// PrimeNG v19
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { MessageModule } from 'primeng/message';
import { PaginatorModule, PaginatorState } from 'primeng/paginator';
import { ConfirmationService, MessageService } from 'primeng/api';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { Drawer } from 'primeng/drawer';
import { Tooltip } from 'primeng/tooltip';

import { Subscription } from 'rxjs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

import { ApiService } from '../../../services/api.service';
import { DeskStateService } from '../../../services/desk-state.service';
import { environment } from '../../../../environments/environment';
import {
  blankFilters,
  ItemStatus,
  MakeType,
  Market,
  SORT_OPTIONS,
  TagSeverity,
} from '../../../models/desk.models';
import { CustomerCartService } from '../../../services/customercart/customerCart.service';

type SortKey = (typeof SORT_OPTIONS)[number]['value'];

/** Response of GET /api/products/gati */
interface GatiListResponse {
  status: boolean;
  data: any[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

const SAVED_ITEMS_KEY = 'savedItems';
const LOAD_DEBOUNCE_MS = 200;

/** Defaults the server already applies: they are NOT sent in the URL. */
const DEFAULT_SORT = 'best';
const DEFAULT_AVAIL = 'store';
/** Only used for the paginator until the server tells us its own page size. */
const FALLBACK_PAGE_SIZE = 12;

const norm = (s: unknown) => (s ?? '').toString().trim().toLowerCase();
const tc = (s: string) =>
  (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

@Component({
  selector: 'app-product-search',
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    RouterLink,
    ButtonModule,
    CardModule,
    InputTextModule,
    SelectModule,
    TagModule,
    MessageModule,
    PaginatorModule,
    Drawer,
    Tooltip,
    ConfirmDialogModule, // <p-confirmdialog /> in the template
  ],
  // ConfirmationService must be provided here (same level as <p-confirmdialog />)
  providers: [ConfirmationService],
  templateUrl: './product-search.component.html',
  styleUrl: './product-search.component.css',
})
export class ProductSearchComponent implements OnInit, OnDestroy {
  private _apiService = inject(ApiService);
  private _messageService = inject(MessageService);
  readonly desk = inject(DeskStateService);

  readonly SORT_OPTIONS = SORT_OPTIONS;

  showCatalog = signal(false);

  toggleCatalog() {
    this.showCatalog.update((v) => !v);
  }

  // ---------- Search-by-tag state ----------
  searchResult = signal<any[]>([]);
  imageFailed = signal<Set<string>>(new Set());

  /** Tag search state: loading while the API answers, notFound when it returns nothing */
  searchState = signal<'idle' | 'loading' | 'notFound'>('idle');
  /** The tag number that was searched (shown in the loading / not-found message) */
  searchedTerm = signal('');
  private searchSub?: Subscription;

  searchFrom = new FormGroup({
    jewel_code: new FormControl('', [Validators.required]),
  });

  sort = signal<SortKey>(DEFAULT_SORT as SortKey);

  /** Page size comes from the server response (not sent in the request). */
  pageSize = signal(FALLBACK_PAGE_SIZE);

  // ---------- Current enquiry (filters are remembered per enquiry) ----------
  readonly cur = this.desk.current;
  readonly f = computed(() => this.cur().f);
  readonly rules = this.desk.marketRules;

  // ---------- Cart (saved in localStorage under "savedItems") ----------
  cartOpen = signal(false);
  savedItems = signal<any[]>(this.readSavedItems());
  private readonly savedCodes = computed(
    () => new Set(this.savedItems().map((i) => i.jewel_code)),
  );

  /** Cart total per currency (one entry unless pieces fall back to a different currency). */
  readonly cartTotals = computed(() => {
    const market = this.cur().market;
    const sums = new Map<string, number>();
    for (const item of this.savedItems()) {
      const { prefix, amount } = this.priceOf(item, market);
      sums.set(prefix, (sums.get(prefix) ?? 0) + amount);
    }
    return [...sums].map(
      ([prefix, amount]) => prefix + amount.toLocaleString('en-IN'),
    );
  });

  // ---------- Products (server-side paging) ----------
  /** Only the current page is held here. */
  pageProducts = signal<any[]>([]);
  readonly visibleProducts = this.pageProducts.asReadonly();

  total = signal(0);
  page = signal(1);
  loading = signal(false);

  /** Category list for the filter dropdown. */
  categories = signal<string[]>([]);

  readonly countText = computed(() => {
    const n = this.total();
    return `${n} piece${n === 1 ? '' : 's'} match${n === 1 ? 'es' : ''}`;
  });

  /** How many filters are currently active (drives the "Clear filters" buttons). */
  readonly activeFilterCount = computed(() => {
    const f = this.f();
    return [
      f.category,
      f.sub,
      f.goldWt,
      f.diaWt,
      f.make,
      f.stone_type,
      f.collection,
    ].filter(Boolean).length;
  });

  /**
   * Only what the user actually chose is sent. With nothing selected the call is just:
   *   /api/products/gati
   * Page 2 and a category:
   *   /api/products/gati?page=2&category=GOLD%20CHAIN
   * (page 1, the default sort, the default availability and the page size are never sent)
   */
  private readonly queryParams = computed<Record<string, string | number>>(
    () => {
      const f = this.f();
      const p: Record<string, string | number> = {};

      if (this.page() > 1) p['page'] = this.page();
      if (this.sort() !== DEFAULT_SORT) p['sort'] = this.sort();
      if (f.avail && f.avail !== DEFAULT_AVAIL) p['avail'] = f.avail;

      if (f.category) p['category'] = f.category;
      if (f.sub) p['sub_category'] = f.sub;
      if (f.collection) p['collection'] = f.collection;
      if (f.stone_type) p['stone_type'] = f.stone_type;
      if (f.make) p['make'] = f.make;
      if (f.goldWt) p['goldWt'] = f.goldWt;
      if (f.diaWt) p['diaWt'] = f.diaWt;
      return p;
    },
  );
  /** Same as queryParams but without the page: a change here means "go back to page 1". */
  private readonly filterKey = computed(() => {
    const { page, ...rest } = this.queryParams();
    return JSON.stringify(rest);
  });
  private readonly queryKey = computed(() =>
    JSON.stringify(this.queryParams()),
  );

  private productsSub?: Subscription;
  private loadTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    // Any filter / sort change → back to page 1.
    effect(() => {
      this.filterKey();
      untracked(() => this.page.set(1));
    });
    // Any query change (including the page) → load that page (debounced, older request cancelled).
    effect(() => {
      this.queryKey();
      untracked(() => this.scheduleLoad());
    });
  }

  ngOnInit() {
    this.loadCategories();
  }

  ngOnDestroy() {
    clearTimeout(this.loadTimer);
    this.productsSub?.unsubscribe();
    this.searchSub?.unsubscribe();
  }

  // =====================================================================
  // Filters
  // =====================================================================
  /** Picking a category also resets the sub-category (it belongs to the old category). */
  setCategory(category: string | null) {
    this.desk.patchCurrent({
      f: { ...this.f(), category: category ?? '', sub: '' },
    });
  }

  clearAll() {
    this.desk.patchCurrent({ f: blankFilters() });
  }

  /** Paginator → just change the page; the query effect loads it. */
  onPage(e: PaginatorState) {
    this.page.set((e.page ?? 0) + 1);
  }

  // =====================================================================
  // Cart
  // =====================================================================
  isPicked(code: string) {
    return this.savedCodes().has(code);
  }

  /** Adds the piece to the cart (with its final_price), or removes it if it is already there. */
  togglePick(item: any, ev?: Event) {
    ev?.stopPropagation();
    this.setSavedItems(
      this.isPicked(item.jewel_code)
        ? this.savedItems().filter((i) => i.jewel_code !== item.jewel_code)
        : [
            ...this.savedItems(),
            { ...item, final_price: this.finalPriceOf(item) },
          ],
    );
  }

  /** RKJ Price (inc. 3% GST), rounded to 2 decimals */
  private finalPriceOf(item: any): number {
    return Math.round((this.getGrandTotal(item) + Number.EPSILON) * 100) / 100;
  }

  private customerCart = inject(CustomerCartService);

  private setSavedItems(items: any[]) {
    this.customerCart.sync(items);
    this.savedItems.set(items);
    try {
      localStorage.setItem(SAVED_ITEMS_KEY, JSON.stringify(items));
    } catch {
      /* storage full or blocked – the cart still works for this session */
    }
  }

  private readSavedItems(): any[] {
    try {
      const items = JSON.parse(localStorage.getItem(SAVED_ITEMS_KEY) ?? '[]');
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  }

  // =====================================================================
  // Item helpers
  // =====================================================================
  /**
   * The server sends `item_status` (already one of the four desk statuses).
   * Falls back to mapping the raw `status` for products that don't have it.
   */
  statusOf(p: any): ItemStatus {
    if (p.item_status) return p.item_status as ItemStatus;
    const s = norm(p.status);
    if (/(^|[^a-z])sold($|[^a-z])/.test(s)) return 'Sold'; // "sold", "sold_out" — not "unsold"
    if (s.includes('reserv') || s.includes('hold')) return 'Reserved';
    if (s.includes('exhibit')) return 'At exhibition';
    return 'In store';
  }

  statusSeverity(s: ItemStatus): TagSeverity {
    return s === 'In store' ? 'success' : s === 'Reserved' ? 'danger' : 'warn';
  }

  /** Diamond / Polki / Gemstone / Gold — from `make_type` (server-derived), else derived here. */
  makeOf(p: any): MakeType {
    if (p.make_type) return p.make_type as MakeType;
    const t = norm(
      `${p.collection} ${p.stone_type} ${p.sub_category} ${p.product_category}`,
    );
    if (t.includes('polki') || t.includes('kundan')) return 'Polki';
    if (p.diamonds?.length) return 'Diamond';
    if (p.stones?.length) return 'Gemstone';
    return 'Gold';
  }

  /** Purity: `material` (e.g. 22 → "22K"), else `purity`, else `quality_code` (e.g. "22" → "22K"). */
  karat(p: any): string {
    return p.material
      ? `${p.material}K`
      : (p.purity ?? (p.quality_code ? `${p.quality_code}K` : ''));
  }

  itemTitle(p: any): string {
    return `${tc(this.makeOf(p))} ${tc(p.sub_category || p.product_category || '')}`.trim();
  }

  specLine(p: any): string {
    const parts: string[] = [];
    const gold = [this.karat(p), p.metal].filter(Boolean).join(' ');
    if (gold || p.net_wt)
      parts.push(`${gold}${p.net_wt ? ` ${p.net_wt} g` : ''}`.trim());
    const dia = this.getTotaldiamondWeight(p.diamonds);
    if (dia)
      parts.push(
        `${this.makeOf(p) === 'Polki' ? 'polki' : 'diamonds'} ${dia.toFixed(2)} ct`,
      );
    if (p.stone_type) parts.push(norm(p.stone_type));
    return parts.join(' · ');
  }

  // ---------- Pricing (spec §5) ----------
  /** Indian-grouped number with 2 decimals, e.g. 73,306.93 */
  money(n: number): string {
    return (n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  /**
   * Middle East: C. No. × market multiplier.
   * India, or no C. No. on the piece: the product price (+ 3% GST).
   * `prefix` is the currency label, ready to put in front of the amount.
   */
  private priceOf(p: any, market: Market): { prefix: string; amount: number } {
    const r = this.rules()[market];
    if (r.mult && +p.c_no) {
      return { prefix: `${r.cur} `, amount: Math.round(+p.c_no * r.mult) };
    }
    return { prefix: '₹', amount: Math.round(this.getGrandTotal(p)) };
  }

  marketPrice(p: any, market: Market): string {
    const { prefix, amount } = this.priceOf(p, market);
    return prefix + amount.toLocaleString('en-IN');
  }

  // =====================================================================
  // Data loading (ERP via /api/products/gati)
  // =====================================================================
  private loadCategories() {
    this._apiService.getGatiFilters().subscribe({
      next: (res: { categories?: string[] }) =>
        this.categories.set(res.categories ?? []),
      error: (err: any) => console.error('Filters API Error:', err),
    });
  }

  /** Waits a moment so quick filter changes don't fire a request per tick. */
  private scheduleLoad() {
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => this.loadProducts(), LOAD_DEBOUNCE_MS);
  }

  /** Loads ONE page; a newer request cancels an older one. */
  loadProducts() {
    this.productsSub?.unsubscribe();
    // Skeleton only when there is nothing on screen yet; otherwise keep the old page until the new one arrives.
    this.loading.set(this.pageProducts().length === 0);

    this.productsSub = this._apiService
      .getGatiProducts(this.queryParams())
      .subscribe({
        next: (res: GatiListResponse) => {
          this.pageProducts.set(res.data ?? []);
          this.total.set(res.total ?? 0);
          if (res.limit) this.pageSize.set(res.limit);
          this.loading.set(false);
          // Server clamped the page (list got shorter) → follow it
          if (res.page && res.page !== this.page()) this.page.set(res.page);
        },
        error: () => {
          this.loading.set(false);
          this.toast('error', 'Failed', 'Could not load products');
        },
      });
  }

  // ---------- Search by tag ----------
  search() {
    const searchValue = this.searchFrom.controls.jewel_code.value;
    if (!searchValue) {
      this.searchFrom.controls.jewel_code.markAsTouched();
      return;
    }
    const term = searchValue.toUpperCase().trim();
    if (!term) {
      this.searchFrom.controls.jewel_code.markAsTouched();
      return;
    }

    // Show "Loading product..." until the API answers (a newer search cancels an older one)
    this.searchSub?.unsubscribe();
    this.searchedTerm.set(term);
    this.searchResult.set([]);
    this.searchState.set('loading');

    this.searchSub = this._apiService.getGatiProduct(term).subscribe({
      next: (res: any) => {
        const list: any[] = res?.data ?? [];
        if (!list.length) {
          this.toast('error', 'Not Found', `No product found for ${term}`);
        }
        this.searchResult.set(list);
        this.searchState.set(list.length ? 'idle' : 'notFound');

        // Close the on-screen keyboard once a product is found
        if (list.length) {
          (document.activeElement as HTMLElement | null)?.blur();
        }
      },
      error: (err) => {
        console.error('Search API Error:', err);
        this.searchState.set('idle');
        this.toast('error', 'Failed', 'Could not search for that tag');
      },
    });
  }

  clearSearch() {
    this.searchSub?.unsubscribe();
    this.searchResult.set([]);
    this.searchState.set('idle');
    this.searchedTerm.set('');
    this.searchFrom.reset({ jewel_code: '' });
  }

  // ---------- Images (per product, so each card has its own state) ----------
  imageUrl(code: string, url?: string) {
    return (
      url || `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(code)}.jpg`
    );
  }
  onImgError(code: string) {
    this.imageFailed.update((s) => new Set(s).add(code));
  }

  // ---------- Calculations ----------
  getTotalDiamondAmount(diamonds: any[]): number {
    return (diamonds || []).reduce((t, d) => t + (d.diamond_amount || 0), 0);
  }
  getTotaldiamondWeight(diamonds: any[]): number {
    return (diamonds || []).reduce((t, d) => t + (d.diamond_weight || 0), 0);
  }
  /** Total number of diamond pieces across all diamond rows */
  getTotalDiamondPieces(diamonds: any[]): number {
    return (diamonds || []).reduce((t, d) => t + (+d.diamond_pieces || 0), 0);
  }
  /** Average diamond rate = total diamond amount / total diamond weight (per carat) */
  getAvgDiamondRate(diamonds: any[]): number {
    const wt = this.getTotaldiamondWeight(diamonds);
    return wt > 0 ? this.getTotalDiamondAmount(diamonds) / wt : 0;
  }
  getTotalStoneWeight(stones: any[]): number {
    return (stones || []).reduce((t, s) => t + (s.stone_weight || 0), 0);
  }
  getTotalStoneAmount(stones: any[]): number {
    return (stones || []).reduce((t, s) => t + (s.stone_sale_amount || 0), 0);
  }
  /** Total number of stone pieces across all stone rows */
  getTotalStonePieces(stones: any[]): number {
    return (stones || []).reduce((t, s) => t + (+s.stone_pieces || 0), 0);
  }
  /** Average stone rate = total stone amount / total stone weight (per carat) */
  getAvgStoneRate(stones: any[]): number {
    const wt = this.getTotalStoneWeight(stones);
    return wt > 0 ? this.getTotalStoneAmount(stones) / wt : 0;
  }

  getMakingChargeAmount(item: any): number {
    const materialSubtotal =
      (item.metal_amt || 0) +
      this.getTotalDiamondAmount(item.diamonds) +
      this.getTotalStoneAmount(item.stones);
    if (item.making_charge)
      return (materialSubtotal * item.making_charge) / 100;
    if (item.making_amt) return item.making_amt;
    return 0;
  }

  /** Metal + diamonds + stones + making (before GST) */
  getSubtotal(item: any): number {
    return (
      (item.metal_amt || 0) +
      this.getTotalDiamondAmount(item.diamonds) +
      this.getTotalStoneAmount(item.stones) +
      this.getMakingChargeAmount(item)
    );
  }

  /** 3% GST on the subtotal */
  getGst(item: any): number {
    return this.getGrandTotal(item) - this.getSubtotal(item);
  }

  getGrandTotal(item: any): number {
    const subtotal = this.getSubtotal(item);
    return subtotal + subtotal * 0.03; // + 3% GST
  }

  private toast(severity: string, summary: string, detail: string) {
    this._messageService.add({ severity, summary, detail });
  }

  private async buildItemPdf(item: any): Promise<Blob> {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const fmt = (n: number) => this.money(n);

    // Header
    doc.setFontSize(16).setFont('helvetica', 'bold');
    doc.text(
      `${item.product_category ?? ''} - ${item.sub_category ?? ''}`.toUpperCase(),
      14,
      18,
    );
    doc.setFontSize(12);
    doc.text(item.jewel_code, pageW - 14, 18, { align: 'right' });

    // Image (optional, skipped if it can't be loaded)
    let y = 26;
    const img = await this.toDataUrl(
      this.imageUrl(item.jewel_code, item.product_image_url),
    );
    if (img) {
      doc.addImage(img, 'JPEG', 14, y, 60, 60);
      y += 66;
    }

    // Price breakdown (same rows as the on-screen card)
    const body: any[] = [
      [
        'Net wt.',
        `${item.net_wt ?? '-'} Gms`,
        '-',
        '-',
        '-',
        item.material ? item.material + 'K' : '-',
        fmt(item.metal_amt),
      ],
      [
        'Making',
        '-',
        '-',
        '-',
        item.making_charge
          ? `${item.making_charge}%`
          : item.making_amt
            ? 'Fixed'
            : '-',
        '-',
        fmt(this.getMakingChargeAmount(item)),
      ],
    ];
    if (item.diamonds?.length) {
      body.push([
        'Total Dia. (B)',
        `${this.getTotaldiamondWeight(item.diamonds).toFixed(2)} Cts`,
        '-',
        '-',
        '-',
        '-',
        fmt(this.getTotalDiamondAmount(item.diamonds)),
      ]);
    }
    if (item.stones?.length) {
      body.push([
        'Total Stone (B)',
        `${this.getTotalStoneWeight(item.stones).toFixed(2)} Cts`,
        '-',
        '-',
        '-',
        '-',
        fmt(this.getTotalStoneAmount(item.stones)),
      ]);
    }
    body.push(
      ['Subtotal (A+B+C)', '', '', '', '', '', fmt(this.getSubtotal(item))],
      ['GST', '-', '-', '-', '3%', '-', fmt(this.getGst(item))],
      [
        'RKJ Price (Inc. GST)',
        '',
        '',
        '',
        '',
        '',
        fmt(this.getGrandTotal(item)),
      ],
    );

    autoTable(doc, {
      startY: y,
      head: [
        [
          'Description',
          'Wt.',
          'Pcs.',
          'Size | Shape',
          'Rate',
          'Qlty',
          'Price (Rs.)',
        ],
      ],
      body,
      theme: 'grid',
      headStyles: { fillColor: [17, 24, 39] },
      styles: { fontSize: 9 },
      columnStyles: { 6: { halign: 'right' } },
      didParseCell: (d) => {
        if (d.section === 'body' && d.row.index === body.length - 1) {
          d.cell.styles.fontStyle = 'bold';
          d.cell.styles.fillColor = [229, 231, 235];
        }
      },
    });

    return doc.output('blob');
  }

  /** Loads an image as a data URL; returns null on CORS/404 errors. */
  private async toDataUrl(url: string): Promise<string | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }
  /** Closes the on-screen keyboard by removing focus from the input */
  closeKeyboard(event: Event): void {
    (event.target as HTMLElement | null)?.blur();
  }
}
