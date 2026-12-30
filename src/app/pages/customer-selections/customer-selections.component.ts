import { DatePipe, TitleCasePipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, of, switchMap, tap } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';

import { environment } from '../../../environments/environment';
import {
  CustomerCart,
  CustomerCartItem,
  CustomerCartService,
} from '../../services/customercart/customerCart.service';
import { FloatLabelModule } from 'primeng/floatlabel';

interface SelectionItem extends CustomerCartItem {
  style_code?: string;
  hsn_no?: string;
  certificate_no?: string;
  item_status?: string;
  product_image_url?: string;
  metal_colour?: string;
  material?: string;
  gross_wt?: number | null;
  net_wt?: number | null;
  metal_amt?: number;
  making_charge?: number;
  making_amt?: number;
  discount_amount?: number;
  gst_rate?: number;
  diamonds?: {
    shape: string;
    size: string;
    colour: string;
    clarity: string;
    diamond_weight: number;
    diamond_pieces: number;
    diamond_amount: number;
  }[];
  stones?: {
    stone_type: string;
    stone_weight: number;
    stone_pieces: number;
    stone_amt: number;
  }[];
}

type Selection = Omit<CustomerCart, 'items'> & { items: SelectionItem[] };
type StatusFilter = 'all' | 'unread' | 'read';

const PAGE_SIZE = 20;

@Component({
  selector: 'app-customer-selections',
  imports: [
    FormsModule,
    RouterLink,
    DatePipe,
    TitleCasePipe,
    ButtonModule,
    InputTextModule,
    SelectModule,
    TagModule,
    FloatLabelModule
],
  templateUrl: './customer-selections.component.html',
  styleUrl: './customer-selections.component.css',
})
export class CustomerSelectionsComponent {
  private cartService = inject(CustomerCartService);
  private route = inject(ActivatedRoute);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);

  readonly statusOptions: { label: string; value: StatusFilter }[] = [
    { label: 'All', value: 'all' },
    { label: 'Unread', value: 'unread' },
    { label: 'Read', value: 'read' },
  ];

  loading = signal(true);
  failed = signal(false);
  selections = signal<Selection[]>([]);

  search = signal('');
  status = signal<StatusFilter>('all');
  limit = signal(PAGE_SIZE);
  /** Selection whose products are shown */
  openId = signal<string | null>(null);
  imageFailed = signal<Set<string>>(new Set());

  /** Search in customer name, tag number and product name */
  filtered = computed(() => {
    const words = this.search().toLowerCase().split(/\s+/).filter(Boolean);
    const status = this.status();
    return this.selections().filter((s) => {
      if (status !== 'all' && s.status !== (status === 'read')) return false;
      const text = [
        s.customerName,
        ...s.items.flatMap((i) => [
          i.jewel_code,
          i.product_category,
          i.sub_category,
        ]),
      ]
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  });
  visible = computed(() => this.filtered().slice(0, this.limit()));

  constructor() {
    // ?id=... comes from the notification card. Runs again when another card is clicked.
    this.route.queryParamMap
      .pipe(
        tap(() => this.loading.set(true)),
        switchMap((params) =>
          this.cartService.getAll().pipe(
            catchError(() => of(null)),
            tap((res) => this.show(res?.data ?? null, params.get('id'))),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  private show(data: CustomerCart[] | null, id: string | null): void {
    this.loading.set(false);
    this.failed.set(!data);
    if (!data) return;
    this.selections.set(data as Selection[]);
    if (!id) return;

    // Open the clicked selection, whatever was searched before
    this.search.set('');
    this.status.set('all');
    this.openId.set(id);
    const position = data.findIndex((s) => s._id === id);
    this.limit.set(Math.max(PAGE_SIZE, position + 1));
    afterNextRender(
      () => {
        const card = this.host.nativeElement.querySelector(
          `[data-id="${CSS.escape(id)}"]`,
        );
        const top = card?.getBoundingClientRect().top ?? 0;
        // Already visible near the top: keep the search box in view
        if (top > 80 && top < window.innerHeight / 2) return;
        card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
      { injector: this.injector },
    );
  }

  setSearch(value: string): void {
    this.search.set(value);
    this.limit.set(PAGE_SIZE);
  }

  setStatus(value: StatusFilter): void {
    this.status.set(value);
    this.limit.set(PAGE_SIZE);
  }

  showMore(): void {
    this.limit.update((n) => n + PAGE_SIZE);
  }

  toggle(id: string): void {
    this.openId.update((open) => (open === id ? null : id));
  }

  // ── Template helpers ──
  imageUrl(item: SelectionItem): string {
    return (
      item.product_image_url ||
      `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(item.jewel_code)}.jpg`
    );
  }

  onImgError(code: string): void {
    this.imageFailed.update((s) => new Set(s).add(code));
  }

  inr(value?: number | null): string {
    return (value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }

  /** "18K White" */
  metal(item: SelectionItem): string {
    return [item.material ? `${item.material}K` : '', item.metal_colour]
      .filter(Boolean)
      .join(' ');
  }

  /** "18%" or "₹1,49,940" */
  making(item: SelectionItem): string {
    if (item.making_charge) return `${item.making_charge}%`;
    return item.making_amt ? `₹${this.inr(item.making_amt)}` : '-';
  }

  diamondCt(item: SelectionItem): string {
    return (item.diamonds ?? [])
      .reduce((t, d) => t + (d.diamond_weight || 0), 0)
      .toFixed(2);
  }

  stoneCt(item: SelectionItem): string {
    return (item.stones ?? [])
      .reduce((t, s) => t + (s.stone_weight || 0), 0)
      .toFixed(2);
  }
}
