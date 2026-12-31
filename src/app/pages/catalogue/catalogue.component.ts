import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, EMPTY, Subject, switchMap } from 'rxjs';

import { MessageService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { Dialog } from 'primeng/dialog';
import { Drawer } from 'primeng/drawer';
import { InputTextModule } from 'primeng/inputtext';
import { PaginatorModule, PaginatorState } from 'primeng/paginator';
import { SelectModule } from 'primeng/select';

import { environment } from '../../../environments/environment';
import { ApiService } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { CustomerCartService } from '../../services/customercart/customerCart.service';

interface Filters {
  category: string | null;
  sub: string | null;
  karats: number[];
  wtMin: number | null;
  wtMax: number | null;
  priceMin: number | null;
  priceMax: number | null;
}

/** Ready-made range. null = no limit on that side. */
interface Range {
  label: string;
  min: number | null;
  max: number | null;
}

const SAVED_ITEMS_KEY = 'savedItems'; // same key as Product Search and Cart
const VIEW_KEY = 'catalogueView';
const MAX_ITEMS = 50; // same limit as the server
const PAGE_SIZE = 24; // full rows with 2 and with 3 columns
const NO_LIMIT = 999999; // the server needs both ends of the weight range

const noFilters = (): Filters => ({
  category: null,
  sub: null,
  karats: [],
  wtMin: null,
  wtMax: null,
  priceMin: null,
  priceMax: null,
});

const titleCase = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());

const toOptions = (list: string[] = []) =>
  list.map((value) => ({ label: titleCase(value), value }));

@Component({
  selector: 'app-catalogue',
  imports: [
    NgTemplateOutlet,
    FormsModule,
    ButtonModule,
    Dialog,
    Drawer,
    InputTextModule,
    PaginatorModule,
    SelectModule,
  ],
  templateUrl: './catalogue.component.html',
})
export class CatalogueComponent implements OnInit {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private customerCart = inject(CustomerCartService);
  private messages = inject(MessageService);

  readonly pageSize = PAGE_SIZE;
  readonly chipOn = 'border-emerald-800 bg-emerald-800 text-white';
  readonly chipOff =
    'border-line hover:border-emerald-600 dark:border-zinc-700';

  readonly sortOptions = [
    { label: 'Newest first', value: 'best' },
    { label: 'Price: low to high', value: 'price_asc' },
    { label: 'Price: high to low', value: 'price_desc' },
    { label: 'Weight: light first', value: 'wt' },
  ];
  readonly weightRanges: Range[] = [
    { label: 'Under 5 g', min: null, max: 5 },
    { label: '5 – 10 g', min: 5, max: 10 },
    { label: '10 – 20 g', min: 10, max: 20 },
    { label: '20 – 50 g', min: 20, max: 50 },
    { label: 'Above 50 g', min: 50, max: null },
  ];
  readonly priceRanges: Range[] = [
    { label: 'Under ₹50,000', min: null, max: 50000 },
    { label: '₹50,000 – 1 Lakh', min: 50000, max: 100000 },
    { label: '₹1 – 3 Lakh', min: 100000, max: 300000 },
    { label: '₹3 – 5 Lakh', min: 300000, max: 500000 },
    { label: 'Above ₹5 Lakh', min: 500000, max: null },
  ];

  // ---------- Filters ----------
  filters = signal<Filters>(noFilters());
  sort = signal('best');
  page = signal(1);

  categories = signal<{ label: string; value: string }[]>([]);
  karats = signal<number[]>([]);
  private allSubs = signal<string[]>([]);
  private categorySubs = signal<string[] | null>(null);
  readonly subCategories = computed(() =>
    toOptions(this.categorySubs() ?? this.allSubs()),
  );

  readonly filterCount = computed(() => {
    const f = this.filters();
    return [
      f.category,
      f.sub,
      f.karats.length,
      f.wtMin ?? f.wtMax,
      f.priceMin ?? f.priceMax,
    ].filter((v) => v !== null && v !== 0).length;
  });

  // ---------- Products ----------
  products = signal<any[]>([]);
  total = signal(0);
  loading = signal(true);
  failed = signal(false);
  imageFailed = signal<Set<string>>(new Set());

  // ---------- Screen ----------
  view = signal<'grid' | 'list'>(
    localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid',
  );
  isDark = signal(localStorage.getItem('theme') === 'dark');
  filtersOpen = signal(false);
  selectionOpen = signal(false);
  detail = signal<any | null>(null);
  searching = signal(false);

  // ---------- Selection ----------
  selected = signal<any[]>(this.readSelection());
  private readonly selectedCodes = computed(
    () => new Set(this.selected().map((i) => i.jewel_code)),
  );
  readonly selectedTotal = computed(() =>
    this.selected().reduce((sum, i) => sum + this.priceOf(i), 0),
  );
  sending = signal(false);
  private sentItems = signal<any[] | null>(null);
  readonly selectionSent = computed(() => this.sentItems() === this.selected());

  private reload = new Subject<void>();

  constructor() {
    // Waits a moment, and a newer request cancels the older one
    this.reload
      .pipe(
        debounceTime(200),
        switchMap(() =>
          this.api.getGatiProducts(this.queryParams()).pipe(
            catchError(() => {
              this.loading.set(false);
              this.failed.set(true);
              return EMPTY;
            }),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((res) => {
        this.products.set(res.data ?? []);
        this.total.set(res.total ?? 0);
        this.page.set(res.page ?? 1);
        this.categorySubs.set(res.meta?.subCategories ?? null);
        this.loading.set(false);
      });
  }

  ngOnInit() {
    this.api.getGatiFilters().subscribe({
      next: (res) => {
        this.categories.set(toOptions(res.categories));
        this.allSubs.set(res.sub_categories ?? []);
        this.karats.set(res.karats ?? []);
      },
      error: (err) => console.error('Filters API Error:', err),
    });
    this.load();
  }

  // =====================================================================
  // Filters
  // =====================================================================
  setFilter(change: Partial<Filters>) {
    this.filters.update((f) => ({ ...f, ...change }));
    this.page.set(1);
    this.load();
  }

  setCategory(category: string | null) {
    this.setFilter({ category, sub: null }); // the old sub-category belongs to the old category
  }

  toggleKarat(karat: number) {
    const now = this.filters().karats;
    this.setFilter({
      karats: now.includes(karat)
        ? now.filter((k) => k !== karat)
        : [...now, karat],
    });
  }

  /** Same button again = remove that range */
  setWeight(r: Range) {
    const off = this.isWeight(r);
    this.setFilter({ wtMin: off ? null : r.min, wtMax: off ? null : r.max });
  }
  isWeight(r: Range) {
    return this.filters().wtMin === r.min && this.filters().wtMax === r.max;
  }

  setPrice(r: Range) {
    const off = this.isPrice(r);
    this.setFilter({
      priceMin: off ? null : r.min,
      priceMax: off ? null : r.max,
    });
  }
  isPrice(r: Range) {
    return (
      this.filters().priceMin === r.min && this.filters().priceMax === r.max
    );
  }

  /** Typed value of a From / To box; empty or wrong = no limit */
  setLimit(key: 'wtMin' | 'wtMax' | 'priceMin' | 'priceMax', ev: Event) {
    const n = parseFloat((ev.target as HTMLInputElement).value);
    this.setFilter({ [key]: n > 0 ? n : null });
  }

  clearFilters() {
    this.setFilter(noFilters());
  }

  setSort(value: string) {
    this.sort.set(value);
    this.page.set(1);
    this.load();
  }

  onPage(e: PaginatorState) {
    this.page.set((e.page ?? 0) + 1);
    this.load();
    window.scrollTo({ top: 0 });
  }

  load() {
    this.loading.set(true);
    this.failed.set(false);
    this.reload.next();
  }

  /** Only what the customer chose is sent */
  private queryParams(): Record<string, string | number> {
    const f = this.filters();
    const p: Record<string, string | number> = {
      page: this.page(),
      limit: PAGE_SIZE,
      sort: this.sort(),
    };
    if (f.category) p['category'] = f.category;
    if (f.sub) p['sub_category'] = f.sub;
    if (f.karats.length) p['karat'] = f.karats.join(',');

    // From bigger than To is still understood
    if (f.wtMin !== null || f.wtMax !== null) {
      const [a, b] = [f.wtMin ?? 0, f.wtMax ?? NO_LIMIT];
      p['goldWt'] = `${Math.min(a, b)}-${Math.max(a, b)}`;
    }
    let [min, max] = [f.priceMin, f.priceMax];
    if (min !== null && max !== null && min > max) [min, max] = [max, min];
    if (min !== null) p['priceMin'] = min;
    if (max !== null) p['priceMax'] = max;
    return p;
  }

  // =====================================================================
  // Search by tag number
  // =====================================================================
  searchTag(input: HTMLInputElement) {
    const code = input.value.trim().toUpperCase();
    if (!code || this.searching()) return;
    this.searching.set(true);
    this.api.getGatiProduct(code).subscribe({
      next: (res) => {
        this.searching.set(false);
        const item = res?.data?.[0];
        if (!item) {
          this.toast('warn', 'Not found', `No product found for ${code}`);
          return;
        }
        input.value = '';
        input.blur(); // closes the phone keyboard
        this.detail.set(item);
      },
      error: () => {
        this.searching.set(false);
        this.toast('error', 'Failed', 'Could not search. Please try again.');
      },
    });
  }

  // =====================================================================
  // Selection (same storage and API as Product Search / Cart)
  // =====================================================================
  isSelected(code: string) {
    return this.selectedCodes().has(code);
  }

  toggleSelect(item: any) {
    const now = this.selected();
    if (this.isSelected(item.jewel_code)) {
      this.saveSelection(now.filter((i) => i.jewel_code !== item.jewel_code));
    } else if (now.length >= MAX_ITEMS) {
      this.toast(
        'warn',
        'Limit reached',
        `You can select ${MAX_ITEMS} pieces.`,
      );
    } else {
      this.saveSelection([
        ...now,
        { ...item, final_price: this.grandTotal(item) },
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
    if (!items.length || this.sending()) return;
    this.sending.set(true);
    this.customerCart.send(items).subscribe({
      next: () => {
        this.sending.set(false);
        this.sentItems.set(items);
        this.toast(
          'success',
          'Selection sent',
          'Our team will contact you soon.',
        );
      },
      error: (err) => {
        this.sending.set(false);
        this.toast(
          'error',
          'Not sent',
          err?.error?.message ||
            'Could not send your selection. Please try again.',
        );
      },
    });
  }

  // =====================================================================
  // Product text and price
  // =====================================================================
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

  /** Rows of the details popup; empty ones are left out */
  detailRows(p: any): { label: string; value: string }[] {
    const dia = this.sum(p.diamonds, 'diamond_weight');
    const stone = this.sum(p.stones, 'stone_weight');
    return [
      { label: 'Type', value: titleCase(p.sub_category) },
      { label: 'Purity', value: this.karat(p) },
      { label: 'Metal colour', value: titleCase(p.metal) },
      { label: 'Net weight', value: p.net_wt ? `${p.net_wt} g` : '' },
      { label: 'Gross weight', value: p.gross_wt ? `${p.gross_wt} g` : '' },
      { label: 'Diamond weight', value: dia ? `${dia.toFixed(2)} ct` : '' },
      { label: 'Stone weight', value: stone ? `${stone.toFixed(2)} ct` : '' },
      { label: 'Collection', value: titleCase(p.collection) },
    ].filter((r) => r.value);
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
  onImageError(code: string) {
    this.imageFailed.update((s) => new Set(s).add(code));
  }

  rupees(n: number): string {
    return '₹' + Math.round(n || 0).toLocaleString('en-IN');
  }

  /** Selected pieces keep the price they were selected at */
  priceOf(p: any): number {
    return p.final_price ?? this.grandTotal(p);
  }

  /** Metal + diamonds + stones + making + 3% GST (same maths as Product Search) */
  grandTotal(p: any): number {
    const material =
      (p.metal_amt || 0) +
      this.sum(p.diamonds, 'diamond_amount') +
      this.sum(p.stones, 'stone_sale_amount');
    const making = p.making_charge
      ? (material * p.making_charge) / 100
      : p.making_amt || 0;
    return Math.round((material + making) * 1.03 * 100) / 100;
  }

  private sum(rows: any[] | undefined, key: string): number {
    return (rows ?? []).reduce((t, r) => t + (r[key] || 0), 0);
  }

  // =====================================================================
  // Screen
  // =====================================================================
  setView(view: 'grid' | 'list') {
    this.view.set(view);
    localStorage.setItem(VIEW_KEY, view);
  }

  toggleTheme() {
    const dark = !this.isDark();
    this.isDark.set(dark);
    document.documentElement.classList.toggle('my-app-dark', dark);
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }

  logOut() {
    this.auth.logout();
  }

  private toast(severity: string, summary: string, detail: string) {
    this.messages.add({ severity, summary, detail });
  }
}
