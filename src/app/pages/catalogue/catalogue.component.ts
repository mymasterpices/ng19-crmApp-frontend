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
import { SliderModule } from 'primeng/slider';

import { ApiService } from '../../services/api.service';
import {
  CatalogueFilters,
  CatalogueService,
  noFilters,
  titleCase,
} from '../../services/catalogue/catalogue.service';
import { CatalogueHeaderComponent } from '../catalogue-header/catalogue-header.component';

/** Filters with a range slider */
type SliderKey = 'metal' | 'price' | 'dia' | 'stone';
type Bounds = { min: number; max: number };

/** The two filter values behind each slider */
const SLIDER_FIELDS = {
  metal: ['wtMin', 'wtMax'],
  price: ['priceMin', 'priceMax'],
  dia: ['diaMin', 'diaMax'],
  stone: ['stoneMin', 'stoneMax'],
} as const;

const VIEW_KEY = 'catalogueView';
const PAGE_SIZE = 24; // full rows with 2 and with 3 columns
const NO_LIMIT = 999999; // the server needs both ends of the weight range
const CURVE = 3; // sliders move slowly at small values, where most pieces are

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
    SliderModule,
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
  // ---------- Filters ----------
  private filters = this.cat.filters;

  categories = signal<{ label: string; value: string }[]>([]);
  karats = signal<number[]>([]);
  metals = signal<string[]>([]);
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
      f.metals.length,
      f.wtMin ?? f.wtMax,
      f.diaMin ?? f.diaMax,
      f.stoneMin ?? f.stoneMax,
      f.priceMin ?? f.priceMax,
    ].filter((v) => v !== null && v !== 0).length;
  });

  // ---------- Range sliders (the handles move from 0 to 100) ----------
  bounds = signal<Record<SliderKey, Bounds> | null>(null);
  private dragged = signal<Partial<Record<SliderKey, number[]>>>({});
  private readonly handles = computed<Record<SliderKey, number[]>>(() => ({
    metal: this.dragged().metal ?? this.handlesOf('metal'),
    price: this.dragged().price ?? this.handlesOf('price'),
    dia: this.dragged().dia ?? this.handlesOf('dia'),
    stone: this.dragged().stone ?? this.handlesOf('stone'),
  }));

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
        // "ranges" comes with the new backend; without it these filters stay hidden
        if (res.ranges) {
          this.metals.set(res.metals ?? []);
          this.bounds.set({
            metal: res.ranges.metalWt,
            price: res.ranges.price,
            dia: res.ranges.diamondWt,
            stone: res.ranges.stoneWt,
          });
        }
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

  toggleMetal(metal: string) {
    const now = this.filters().metals;
    this.setFilter({
      metals: now.includes(metal)
        ? now.filter((m) => m !== metal)
        : [...now, metal],
    });
  }

  // ---------- Range sliders ----------
  /** A handle at the very end means "no limit" on that side */
  onSlide(key: SliderKey, values: number[] | undefined) {
    const b = this.bounds()?.[key];
    if (!b || !values) return;
    const [from, to] = [Math.min(...values), Math.max(...values)];
    this.dragged.update((d) => ({ ...d, [key]: [from, to] }));
    const [min, max] = SLIDER_FIELDS[key];
    this.setFilter({
      [min]: from <= 0 ? null : this.valueAt(from, b, key, Math.floor),
      [max]: to >= 100 ? null : this.valueAt(to, b, key, Math.ceil),
    });
  }

  handlesFor(key: SliderKey): number[] {
    return this.handles()[key];
  }

  /** Chosen range in words, e.g. "₹50,000 – ₹3,00,000" or "Up to 2 ct" */
  rangeText(key: SliderKey): string {
    const [min, max] = this.limits(key);
    const text = (n: number) =>
      key === 'price'
        ? this.cat.rupees(n)
        : `${n} ${key === 'metal' ? 'g' : 'ct'}`;
    if (min === null && max === null) return 'Any';
    if (min === null) return `Up to ${text(max!)}`;
    if (max === null) return `${text(min)} and above`;
    return `${text(min)} – ${text(max)}`;
  }

  private limits(key: SliderKey): (number | null)[] {
    return SLIDER_FIELDS[key].map((field) => this.filters()[field]);
  }

  /** Handle position -> round value */
  private valueAt(
    position: number,
    { min, max }: Bounds,
    key: SliderKey,
    round: (n: number) => number,
  ): number {
    const exact = min + (max - min) * (position / 100) ** CURVE;
    const step =
      key === 'price'
        ? exact < 100000
          ? 1000
          : exact < 1000000
            ? 10000
            : 50000
        : exact < 1
          ? 0.05
          : exact < 10
            ? 0.1
            : 1;
    return +(round(+(exact / step).toFixed(6)) * step).toFixed(2);
  }

  /** Filter values -> handle positions */
  private handlesOf(key: SliderKey): number[] {
    const b = this.bounds()?.[key];
    if (!b || b.max <= b.min) return [0, 100];
    const position = (value: number) => {
      const share = (value - b.min) / (b.max - b.min);
      return Math.min(1, Math.max(0, share)) ** (1 / CURVE) * 100;
    };
    const [min, max] = this.limits(key);
    return [
      min === null ? 0 : position(min),
      max === null ? 100 : position(max),
    ].sort((a, b) => a - b);
  }

  /** Typed value of a From / To box; empty or wrong = no limit */
  setLimit(key: 'wtMin' | 'wtMax' | 'priceMin' | 'priceMax', ev: Event) {
    const n = parseFloat((ev.target as HTMLInputElement).value);
    this.dragged.set({}); // the slider follows the typed value
    this.setFilter({ [key]: n > 0 ? n : null });
  }

  clearFilters() {
    this.dragged.set({});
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
    if (f.metals.length) p['metal'] = f.metals.join(',');

    // From bigger than To is still understood
    if (f.wtMin !== null || f.wtMax !== null) {
      const [a, b] = [f.wtMin ?? 0, f.wtMax ?? NO_LIMIT];
      p['goldWt'] = `${Math.min(a, b)}-${Math.max(a, b)}`;
    }
    // 0.001: pieces without any diamond / stone are left out
    if (f.diaMin !== null || f.diaMax !== null) {
      p['diaWt'] = `${f.diaMin || 0.001}-${f.diaMax ?? NO_LIMIT}`;
    }
    if (f.stoneMin !== null || f.stoneMax !== null) {
      p['stoneWt'] = `${f.stoneMin || 0.001}-${f.stoneMax ?? NO_LIMIT}`;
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
