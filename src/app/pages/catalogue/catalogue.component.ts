import {
  afterNextRender,
  Component,
  computed,
  inject,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, EMPTY, Subject, switchMap } from 'rxjs';

import { ButtonModule } from 'primeng/button';
import { Drawer } from 'primeng/drawer';
import { InputTextModule } from 'primeng/inputtext';
import { PaginatorModule, PaginatorState } from 'primeng/paginator';
import { SelectModule } from 'primeng/select';

import { ApiService } from '../../services/api.service';
import {
  CatalogueFilters,
  CatalogueService,
  noFilters,
  titleCase,
} from '../../services/catalogue/catalogue.service';
import { CatalogueHeaderComponent } from '../catalogue-header/catalogue-header.component';

/** Ready-made range. null = no limit on that side. */
interface Range {
  label: string;
  min: number | null;
  max: number | null;
}

const VIEW_KEY = 'catalogueView';
const PAGE_SIZE = 24; // full rows with 2 and with 3 columns
const NO_LIMIT = 999999; // the server needs both ends of the weight range

const toOptions = (list: string[] = []) =>
  list.map((value) => ({ label: titleCase(value), value }));

@Component({
  selector: 'app-catalogue',
  imports: [
    NgTemplateOutlet,
    FormsModule,
    RouterLink,
    CatalogueHeaderComponent,
    ButtonModule,
    Drawer,
    InputTextModule,
    PaginatorModule,
    SelectModule,
  ],
  templateUrl: './catalogue.component.html',
})
export class CatalogueComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  readonly cat = inject(CatalogueService); // selection, prices, place in the list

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
  private filters = this.cat.filters;

  categories = signal<{ label: string; value: string }[]>([]);
  karats = signal<number[]>([]);
  private allSubs = signal<string[]>([]);
  readonly subCategories = computed(() =>
    toOptions(this.cat.subCategories() ?? this.allSubs()),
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
  loading = signal(true);
  failed = signal(false);
  imageFailed = signal<Set<string>>(new Set());

  // ---------- Screen ----------
  view = signal<'grid' | 'list'>(
    localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid',
  );
  filtersOpen = signal(false);

  private reload = new Subject<void>();

  constructor() {
    this.cat.start();
    // Back from a product: same place in the list
    afterNextRender(() => window.scrollTo({ top: this.cat.scrollY }));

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
        this.cat.products.set(res.data ?? []);
        this.cat.total.set(res.total ?? 0);
        this.cat.page.set(res.page ?? 1);
        this.cat.subCategories.set(res.meta?.subCategories ?? null);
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

  ngOnDestroy() {
    this.cat.scrollY = window.scrollY;
  }

  // =====================================================================
  // Filters
  // =====================================================================
  setFilter(change: Partial<CatalogueFilters>) {
    this.filters.update((f) => ({ ...f, ...change }));
    this.cat.page.set(1);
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
    this.cat.sort.set(value);
    this.cat.page.set(1);
    this.load();
  }

  onPage(e: PaginatorState) {
    this.cat.page.set((e.page ?? 0) + 1);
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
      page: this.cat.page(),
      limit: PAGE_SIZE,
      sort: this.cat.sort(),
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

  onImageError(code: string) {
    this.imageFailed.update((s) => new Set(s).add(code));
  }

  // =====================================================================
  // Screen
  // =====================================================================
  setView(view: 'grid' | 'list') {
    this.view.set(view);
    localStorage.setItem(VIEW_KEY, view);
  }
}
